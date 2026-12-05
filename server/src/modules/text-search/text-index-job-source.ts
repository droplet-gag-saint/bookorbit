import { Injectable, type OnModuleInit } from '@nestjs/common';
import { Permission, type JobActionKind, type JobCounts, type JobSubject } from '@bookorbit/types';

import { LibraryScopeService } from '../../common/library-scope/library-scope.service';
import type { RequestUser } from '../../common/types/request-user';
import { compareJobPositions, type JobKey } from '../jobs/job-keyset';
import type {
  JobAccess,
  JobOwnerFilter,
  JobSource,
  JobViewer,
  SourceActionResult,
  SourceCountQuery,
  SourceListQuery,
  SourceRow,
} from '../jobs/job-source';
import { JobSourceRegistry } from '../jobs/job-source.registry';
import { TextSearchIndexerService } from './text-search-indexer.service';

/** Unreadable books are not a failed job: the library settings count them, so nothing reaches Failed. */
const NO_FAILED_WINDOW_MS = 0;
/** Where the rows open: the library list, whose settings show each library's progress. */
const SETTINGS_URL = '/settings/libraries';
const NO_COUNTS: JobCounts = { queue: 0, needsYou: 0, failed: 0, running: 0, queued: 0, paused: 0 };

/** `run`: the pass running now. `last`: the last one that finished since the server started. */
type TextIndexBucket = 'run' | 'last';

export interface TextIndexJobRow extends SourceRow {
  bucket: TextIndexBucket;
  /** The book being read, while the pass runs. */
  current: { libraryId: number; title: string } | null;
}

function microseconds(at: Date | string): number {
  return new Date(at).getTime() * 1000;
}

/** The same rule as the status route: whoever manages libraries. */
function managesLibraries(user: RequestUser): boolean {
  return user.active && (user.isSuperuser || user.permissions.includes(Permission.ManageLibraries));
}

function coversOwnerless(owner: JobOwnerFilter): boolean {
  return owner === null || owner.ownerless;
}

/**
 * The full-text indexer in the Jobs area, as one summary row: the pass through the queue running now
 * in Queue, and the last one to finish in History until the server restarts. The indexer keeps its
 * queue in memory, so there is nothing older to list. No action applies: the library setting is the
 * way to start or stop it.
 */
@Injectable()
export class TextIndexJobSource implements JobSource<TextIndexJobRow>, OnModuleInit {
  readonly type = 'text-index' as const;
  readonly failedWindowMs = NO_FAILED_WINDOW_MS;

  constructor(
    private readonly registry: JobSourceRegistry,
    private readonly indexer: TextSearchIndexerService,
    private readonly scope: LibraryScopeService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  access(user: RequestUser): JobAccess {
    return { own: false, all: managesLibraries(user) };
  }

  list(query: SourceListQuery, viewer: JobViewer): Promise<TextIndexJobRow[]> {
    if (!viewer.access.all || !coversOwnerless(query.owner) || query.limit <= 0) return Promise.resolve([]);
    const row = query.view === 'queue' ? this.runRow() : query.view === 'history' ? this.lastRow() : null;
    if (!row) return Promise.resolve([]);
    if (query.after !== null && compareJobPositions(query.view, { ...row.key, typeIndex: query.typeIndex }, query.after) <= 0) {
      return Promise.resolve([]);
    }
    return Promise.resolve([row]);
  }

  counts(query: SourceCountQuery, viewer: JobViewer): Promise<JobCounts> {
    if (!viewer.access.all || !coversOwnerless(query.owner) || !this.indexer.currentRun()) return Promise.resolve({ ...NO_COUNTS });
    return Promise.resolve({ ...NO_COUNTS, queue: 1, running: 1 });
  }

  /** Names the book being read, unless it is in a library the viewer cannot reach. */
  async describe(rows: TextIndexJobRow[], viewer: JobViewer): Promise<Map<string, JobSubject>> {
    const libraryIds = [...new Set(rows.flatMap((row) => (row.current ? [row.current.libraryId] : [])))];
    const visible = new Set(libraryIds.length > 0 ? await this.scope.filterVisible(viewer.user, libraryIds) : []);
    return new Map(
      rows.map((row) => {
        const byline = row.current && visible.has(row.current.libraryId) ? row.current.title : null;
        return [row.nativeId, { label: null, byline, url: SETTINGS_URL, image: null }];
      }),
    );
  }

  actions(): { actions: JobActionKind[]; note: string | null } {
    return { actions: [], note: null };
  }

  act(_action: JobActionKind, nativeIds: string[], viewer: JobViewer): Promise<SourceActionResult[]> {
    return Promise.resolve(
      nativeIds.map((id): SourceActionResult => {
        if (!viewer.access.all) return { id, outcome: 'not-found', status: null };
        if (id === 'run' && this.indexer.currentRun()) return { id, outcome: 'skipped', status: 'running' };
        if (id === 'last' && this.indexer.lastRun()) return { id, outcome: 'skipped', status: 'completed' };
        return { id, outcome: 'not-found', status: null };
      }),
    );
  }

  private runRow(): TextIndexJobRow | null {
    const run = this.indexer.currentRun();
    if (!run) return null;
    // Running leads the Queue, as every type's running rows do.
    const key: JobKey = { prefix: [0, 0], suffix: [microseconds(run.startedAt)], id: 'run' };
    return {
      nativeId: 'run',
      key,
      bucket: 'run',
      current: run.current ? { libraryId: run.current.libraryId, title: run.current.title } : null,
      item: {
        kind: null,
        shape: 'queue',
        status: 'running',
        reason: null,
        phase: null,
        done: run.done,
        total: run.total,
        percent: null,
        position: null,
        requester: null,
        cost: null,
        createdAt: run.startedAt,
        startedAt: run.startedAt,
        pausedAt: null,
        finishedAt: null,
        extra: run.failed > 0 ? { failed: run.failed } : null,
      },
    };
  }

  private lastRow(): TextIndexJobRow | null {
    const last = this.indexer.lastRun();
    if (!last) return null;
    const key: JobKey = { prefix: [microseconds(last.finishedAt)], suffix: [], id: 'last' };
    return {
      nativeId: 'last',
      key,
      bucket: 'last',
      current: null,
      item: {
        kind: null,
        shape: 'queue',
        status: 'completed',
        reason: null,
        phase: null,
        done: last.done,
        total: last.done,
        percent: null,
        position: null,
        requester: null,
        cost: null,
        createdAt: last.startedAt.toISOString(),
        startedAt: last.startedAt.toISOString(),
        pausedAt: null,
        finishedAt: last.finishedAt.toISOString(),
        extra: last.failed > 0 ? { failed: last.failed } : null,
      },
    };
  }
}
