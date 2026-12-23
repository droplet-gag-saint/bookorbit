import { Injectable } from '@nestjs/common';
import type { TextSearchGroup, TextSearchHit, TextSearchResponse, TextSearchStatus } from '@bookorbit/types';

import { LibraryScopeService } from '../../common/library-scope/library-scope.service';
import type { RequestUser } from '../../common/types/request-user';
import { BookService } from '../book/book.service';
import { LibraryService } from '../library/library.service';
import { isCorrectable, pickCorrections } from './query/corrections';
import { isEmptyTextQuery, parseTextQuery } from './query/parse-query';
import { andTsQuery, followedByTsQuery, idf, leaveOut, notTsQuery, orTsQuery, tsqueryLexemes, wordTsQuery, type TsQueryText } from './query/tsquery';
import { TextSearchIndexRepository } from './text-search-index.repository';
import { TextSearchIndexerService } from './text-search-indexer.service';
import { TextSearchRepository, type SearchBranch, type SearchTx, type StageRow } from './text-search.repository';

/** Passages parsed again for ranking in the strict stages, and in the looser ones, where coverage decides. */
const RERANK_STRICT = 300;
const RERANK_LOOSE = 100;
/** Below this many passages for its rarest word, a query also earns a bonus for its words in typed order. */
const PHRASE_BONUS_MAX_PASSAGES = 3000;
/** The looser stages only use words in at most this share of passages: every match costs a row visit. */
const SELECTIVE_SHARE = 0.01;
const LOOSE_BUDGET_FACTOR = 6;
/**
 * A stage that finds this many results is the last one. It is the same for every page and page size, so
 * that all of them run the same stages and report the same total.
 */
const ENOUGH_RESULTS = 20;

/** A plain word or a quoted phrase, as the index sees it. */
interface Unit {
  raw: string;
  /** Its first lexeme as typed, before other forms or spellings join it. */
  word: string;
  tsquery: TsQueryText;
  lexemes: string[];
  /** Passages holding it: its rarest lexeme, or the commonest of its forms and spellings. */
  df: number;
  idf: number;
  corrections: string[];
  /** Any one of the lexemes is a match: they are forms of one word, not the words of a phrase. */
  anyOf: boolean;
  /** A stop word in one of the books' main languages: too common to ask for unless there is nothing else. */
  common: boolean;
}

export interface TextSearchRequest {
  q: string;
  group?: TextSearchGroup;
  libraryId?: number;
  bookId?: number;
  limit?: number;
  offset?: number;
}

/** Whether content filters hide some books of the libraries this user can open. */
function hasContentFilters(user: RequestUser): boolean {
  if (user.isSuperuser) return false;
  const { includeTagIds, excludeTagIds, includeGenreIds, excludeGenreIds } = user.contentFilters;
  return [includeTagIds, excludeTagIds, includeGenreIds, excludeGenreIds].some((ids) => ids.length > 0);
}

/** Whether some passage the user can see matches: the word counts are shared by every library. */
type IsVisible = (tsquery: TsQueryText) => Promise<boolean>;

interface StagePlan {
  branches: SearchBranch[];
  combine: 'sum' | 'max';
  rankQuery: TsQueryText;
  rerank: number;
}

/**
 * Full-text search over the passages of every book the user can see. A query runs in stages, each
 * only while the ones before found too little, and a looser stage's hits always rank below a stricter
 * one's. Listing one book's passages stops at the first stage that finds any, which is the stage that
 * found the book:
 *
 * 1. strict: every word, in any of its forms, and every phrase exactly.
 * 2. corrected: words in no book the user can see are replaced by their nearest spellings in those books.
 * 3. relaxed: all words but one, then all but two, weighted by how rare the words that matched are.
 * 4. any: passages with any of the rarer words.
 */
@Injectable()
export class TextSearchService {
  constructor(
    private readonly repository: TextSearchRepository,
    private readonly indexRepository: TextSearchIndexRepository,
    private readonly indexer: TextSearchIndexerService,
    private readonly scope: LibraryScopeService,
    private readonly bookService: BookService,
    private readonly libraryService: LibraryService,
  ) {}

  async search(user: RequestUser, request: TextSearchRequest): Promise<TextSearchResponse> {
    const started = Date.now();
    const group = request.group ?? 'book';
    const limit = request.limit ?? 20;
    const offset = request.offset ?? 0;
    const empty = (available: boolean): TextSearchResponse => ({
      query: request.q,
      group,
      total: 0,
      tookMs: Date.now() - started,
      hits: [],
      corrections: {},
      available,
    });

    const [enabled, accessible] = await Promise.all([this.repository.enabledLibraryIds(), this.libraryService.findAccessibleLibraryIds(user)]);
    const accessibleSet = new Set(accessible);
    const available = enabled.some((id) => accessibleSet.has(id));
    const parsed = parseTextQuery(request.q);
    if (!available || isEmptyTextQuery(parsed)) return empty(available);

    const visible = await this.bookService.accessibleBooksWhere(user);
    const { rows, total, corrections } = await this.repository.read(async (tx) => {
      const stemmers = await this.repository.stemmers(tx);
      const typed = await this.resolveWords(tx, parsed.terms, stemmers);
      const phrases = await this.resolve(tx, parsed.phrases);
      const excluded = [...(await this.resolveWords(tx, parsed.excludedTerms, stemmers)), ...(await this.resolve(tx, parsed.excludedPhrases))];
      const rare = typed.filter((unit) => !unit.common);
      const terms = rare.length > 0 || phrases.length > 0 ? rare : [...typed];
      if (terms.length === 0 && phrases.length === 0) return { rows: [], total: 0, corrections: {} };

      const passages = Math.max(await this.repository.totalPassages(tx), 1);
      await this.attachIdf(tx, [...terms, ...phrases], passages);
      const must = phrases.map((unit) => unit.tsquery);
      const nots = excluded.map((unit) => notTsQuery(unit.tsquery));
      const need = offset + limit;
      const enough = group === 'passage' && request.bookId ? 1 : ENOUGH_RESULTS;
      const merged: StageRow[] = [];
      const seen = new Set<string>();
      let found = 0;

      const run = async (plan: StagePlan): Promise<boolean> => {
        if (plan.branches.length === 0 || plan.branches.some((branch) => !branch.tsquery)) return false;
        const stageRows = await this.repository.runStage(tx, {
          ...plan,
          // Built per stage: after a correction a snippet built from the misspelling would mark nothing.
          highlightQuery: orTsQuery([...terms, ...phrases].map((unit) => unit.tsquery)),
          group,
          limit: need,
          offset: 0,
          visible,
          libraryIds: request.libraryId ? [request.libraryId] : [],
          bookIds: request.bookId ? [request.bookId] : [],
        });
        found = Math.max(found, stageRows[0]?.total ?? 0);
        for (const row of stageRows) {
          const key = group === 'book' ? String(row.bookId) : `${row.fileId}:${row.seq}`;
          if (seen.has(key)) continue;
          seen.add(key);
          merged.push(row);
        }
        return found >= enough;
      };

      // The word counts cover every library, so what they say is only shared with someone who sees them all.
      const restricted = !enabled.every((id) => accessibleSet.has(id)) || hasContentFilters(user);
      const isVisible: IsVisible = async (tsquery) => !restricted || (await this.repository.anyVisible(tx, tsquery, visible));
      await this.runStages(tx, run, typed, terms, phrases, must, nots, passages, stemmers, isVisible);
      const fixed = Object.fromEntries(terms.filter((unit) => unit.corrections.length > 0).map((unit) => [unit.raw, unit.corrections]));
      return { rows: merged.slice(offset, offset + limit), total: found, corrections: fixed };
    });

    const cards = new Map((await this.bookService.findCardsByIds(user, [...new Set(rows.map((row) => row.bookId))])).map((card) => [card.id, card]));
    const hits: TextSearchHit[] = rows.flatMap((row) => {
      const book = cards.get(row.bookId);
      if (!book) return [];
      return [
        {
          passageId: `${row.fileId}:${row.seq}`,
          bookId: row.bookId,
          fileId: row.fileId,
          format: row.format,
          book,
          section: row.section,
          chapterTitle: row.chapterTitle,
          snippet: row.snippet,
          cfi: row.cfi,
          matchCount: group === 'book' ? row.matchCount : 1,
          score: Math.round(row.score * 1e6) / 1e6,
        },
      ];
    });
    return { query: request.q, group, total, tookMs: Date.now() - started, hits, corrections, available };
  }

  /**
   * Each library's progress and share of the index, and the indexer's current pass, for the libraries
   * this manager can reach. A library's size is its share of the passages on disk, by passage count;
   * the word counts are shared, so only the total includes them.
   */
  async status(user: RequestUser): Promise<TextSearchStatus> {
    const [counts, sizes, visibleIds] = await Promise.all([
      this.indexRepository.libraryCounts(),
      this.indexRepository.sizes(),
      this.scope.visibleIdsOrAll(user),
    ]);
    const visible = visibleIds === null ? null : new Set(visibleIds);
    const queued = this.indexer.queuedByLibrary();
    const retrying = this.indexer.retryingByLibrary();
    const passages = counts.reduce((total, library) => total + library.passages, 0);
    const run = this.indexer.currentRun();
    // The book being read stays unnamed for a manager who cannot reach its library.
    if (run?.current && visible && !visible.has(run.current.libraryId)) run.current = null;
    return {
      libraries: counts
        .filter((library) => !visible || visible.has(library.libraryId))
        .map(({ lastIndexedAt, ...library }) => ({
          ...library,
          failed: Math.min(library.failed + (retrying.get(library.libraryId) ?? 0), library.files - library.indexed),
          queued: queued.get(library.libraryId) ?? 0,
          bytes: passages > 0 ? Math.round((sizes.passages * library.passages) / passages) : 0,
          lastIndexedAt: lastIndexedAt?.toISOString() ?? null,
        })),
      pending: this.indexer.pending,
      bytes: sizes.passages + sizes.other,
      run,
    };
  }

  private async runStages(
    tx: SearchTx,
    run: (plan: StagePlan) => Promise<boolean>,
    typed: Unit[],
    terms: Unit[],
    phrases: Unit[],
    must: TsQueryText[],
    nots: TsQueryText[],
    passages: number,
    stemmers: readonly string[],
    isVisible: IsVisible,
  ): Promise<boolean> {
    const weightOf = (units: Unit[]): number => units.reduce((total, unit) => total + unit.idf, 0);

    // Every word, plus a bonus for passages with the words in the order typed. The GIN index cannot
    // check word order, so the bonus re-parses every passage holding all the words: only worth it
    // while the rarest word keeps that set small.
    const allWords = (): SearchBranch[] => {
      const every = andTsQuery([...terms.map((unit) => unit.tsquery), ...must, ...nots]);
      const weight = weightOf([...terms, ...phrases]);
      const branches: SearchBranch[] = [{ tsquery: every, weight }];
      if (typed.length >= 2 && terms.length > 0 && Math.min(...terms.map((unit) => unit.df)) <= PHRASE_BONUS_MAX_PASSAGES) {
        // Stop words included, so their gaps count as they do in the text.
        const inOrder = followedByTsQuery(typed.map((unit) => unit.tsquery));
        branches.push({ tsquery: andTsQuery([inOrder, ...must, ...nots]), weight });
      }
      return branches;
    };

    const strict = allWords();
    if (await run({ branches: strict, combine: 'sum', rankQuery: strict[0].tsquery, rerank: RERANK_STRICT })) return true;

    if (await this.correct(tx, terms, passages, stemmers, isVisible)) {
      const live = terms.filter((unit) => unit.tsquery);
      terms.splice(0, terms.length, ...live);
      // Every word turned out to be a misspelled stop word: what is left excludes words but looks for none.
      if (terms.length === 0 && phrases.length === 0) return false;
      const fixed = allWords();
      if (fixed[0].tsquery && (await run({ branches: fixed, combine: 'sum', rankQuery: fixed[0].tsquery, rerank: RERANK_STRICT }))) return true;
    }

    const loose = orTsQuery(terms.map((unit) => unit.tsquery));
    const known = terms.filter((unit) => unit.df > 0);
    for (const [leftOut, maxWords] of [
      [1, 12],
      [2, 8],
    ] as const) {
      if (known.length - leftOut < 2 || known.length > maxWords) continue;
      const branches = leaveOut(known, leftOut).map((keep) => ({
        tsquery: andTsQuery([...keep.map((unit) => unit.tsquery), ...must, ...nots]),
        weight: weightOf(keep),
      }));
      if (await run({ branches, combine: 'max', rankQuery: loose, rerank: RERANK_LOOSE })) return true;
    }

    // Rarest words first, while their matches fit the budget: an OR over a common word would bring in most of the library.
    const budget = SELECTIVE_SHARE * passages * LOOSE_BUDGET_FACTOR;
    const selective: Unit[] = [];
    let used = 0;
    for (const unit of [...known].sort((a, b) => a.df - b.df)) {
      if (selective.length > 0 && (used + unit.df > budget || unit.df > SELECTIVE_SHARE * passages * 4)) break;
      selective.push(unit);
      used += unit.df;
    }
    if (terms.length >= 2 && selective.length > 0) {
      const branches = selective.map((unit) => ({ tsquery: andTsQuery([unit.tsquery, ...must, ...nots]), weight: unit.idf }));
      return await run({ branches, combine: 'sum', rankQuery: loose, rerank: RERANK_LOOSE });
    }
    return false;
  }

  /** Gives each word that is in no book the user can see its nearest spellings. True when any word was changed. */
  private async correct(tx: SearchTx, terms: Unit[], passages: number, stemmers: readonly string[], isVisible: IsVisible): Promise<boolean> {
    const unknown: Unit[] = [];
    for (const unit of terms) {
      if (!isCorrectable(unit.raw) || (unit.df > 0 && (await this.isKnown(tx, unit, stemmers)) && (await isVisible(unit.tsquery)))) continue;
      const candidates = await this.repository.vocabCandidates(tx, unit.word);
      const nearest = await pickCorrections(unit.word, candidates, (candidate) => isVisible(wordTsQuery(candidate)));
      // A word whose nearest spelling is another form of it, such as "gâteau" beside "gâteaux", is no misspelling.
      if (nearest.some((candidate) => unit.lexemes.includes(candidate))) continue;
      unit.corrections = nearest;
      unknown.push(unit);
    }
    const changed = unknown.filter((unit) => unit.corrections.length > 0);
    if (changed.length === 0) return false;
    const alternatives = await this.resolveWords(
      tx,
      changed.flatMap((unit) => unit.corrections),
      stemmers,
    );
    let at = 0;
    for (const unit of changed) {
      const alts = alternatives.slice(at, at + unit.corrections.length);
      at += unit.corrections.length;
      // The likeliest spelling is a stop word ("wuold" for "would"): the word adds nothing to search for.
      if (!alts[0] || alts[0].common) {
        unit.tsquery = '';
        continue;
      }
      unit.tsquery = orTsQuery([unit.tsquery, ...alts.map((alt) => alt.tsquery)]);
      unit.lexemes = alts.flatMap((alt) => alt.lexemes);
      unit.anyOf = true;
    }
    await this.attachIdf(
      tx,
      terms.filter((unit) => unit.tsquery),
      passages,
    );
    return true;
  }

  /**
   * Whether the books have the word itself, or another form of it in their main language. A form in another
   * of their languages is too weak a sign: French reads the typo "sevant" as a form of "sever".
   */
  private async isKnown(tx: SearchTx, unit: Unit, stemmers: readonly string[]): Promise<boolean> {
    if (unit.lexemes.includes(unit.word) || stemmers.length < 2) return true;
    const [main] = await this.repository.wordForms(tx, [{ raw: unit.raw, lexeme: unit.word }], stemmers.slice(0, 1));
    return main.forms.length > 0;
  }

  private async resolve(tx: SearchTx, words: readonly string[]): Promise<Unit[]> {
    const tsqueries = await this.repository.toTsQueries(tx, words);
    return words
      .map((raw, i) => ({ raw, tsquery: tsqueries[i] ?? '', lexemes: tsqueryLexemes(tsqueries[i] ?? '') }))
      .filter((unit) => unit.tsquery)
      .map((unit) => ({
        ...unit,
        word: unit.lexemes[0],
        df: 0,
        idf: 0,
        corrections: [],
        anyOf: false,
        common: false,
      }));
  }

  /** Plain words, each matched in every form the books use, such as its plural. Quoted phrases stay exact. */
  private async resolveWords(tx: SearchTx, words: readonly string[], stemmers: readonly string[]): Promise<Unit[]> {
    const units = await this.resolve(tx, words);
    const lookups = units.map((unit) => ({ raw: unit.raw, lexeme: unit.lexemes.length === 1 ? unit.lexemes[0] : '' }));
    const found = await this.repository.wordForms(tx, lookups, stemmers);
    return units.map((unit, i) => {
      const { common, forms } = found[i];
      if (forms.length === 0) return { ...unit, common };
      return { ...unit, common, lexemes: forms, tsquery: orTsQuery(forms.map(wordTsQuery)), anyOf: true };
    });
  }

  private async attachIdf(tx: SearchTx, units: Unit[], passages: number): Promise<void> {
    const counts = await this.repository.lexemeCounts(tx, [...new Set(units.flatMap((unit) => unit.lexemes))]);
    for (const unit of units) {
      const dfs = unit.lexemes.length > 0 ? unit.lexemes.map((lexeme) => counts.get(lexeme) ?? 0) : [passages];
      unit.df = unit.anyOf ? Math.max(...dfs) : Math.min(...dfs);
      unit.idf = idf(passages, unit.df);
    }
  }
}
