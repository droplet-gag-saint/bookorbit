import { describe, expect, it, vi } from 'vitest';
import { JOB_TYPES, Permission, type TextSearchIndexRun } from '@bookorbit/types';

import type { LibraryScopeService } from '../../common/library-scope/library-scope.service';
import type { RequestUser } from '../../common/types/request-user';
import type { JobViewer, SourceListQuery } from '../jobs/job-source';
import { JobSourceRegistry } from '../jobs/job-source.registry';
import { TextIndexJobSource } from './text-index-job-source';
import type { FinishedIndexRun, TextSearchIndexerService } from './text-search-indexer.service';

const RUN: TextSearchIndexRun = {
  startedAt: '2026-12-05T15:00:00.000Z',
  done: 40,
  total: 300,
  failed: 1,
  current: { libraryId: 2, bookId: 9, title: 'Gilead' },
};
const LAST: FinishedIndexRun = {
  startedAt: new Date('2026-12-05T14:00:00.000Z'),
  finishedAt: new Date('2026-12-05T14:05:00.000Z'),
  done: 100,
  failed: 0,
};

function user(permissions: Permission[]): RequestUser {
  return { id: 1, active: true, isSuperuser: false, permissions } as unknown as RequestUser;
}

function setup(run: TextSearchIndexRun | null, last: FinishedIndexRun | null, visibleLibraries: number[] = [2]) {
  const indexer = { currentRun: vi.fn(() => run), lastRun: vi.fn(() => last) };
  const scope = { filterVisible: vi.fn((_user: RequestUser, ids: number[]) => Promise.resolve(ids.filter((id) => visibleLibraries.includes(id)))) };
  const source = new TextIndexJobSource(
    new JobSourceRegistry(),
    indexer as unknown as TextSearchIndexerService,
    scope as unknown as LibraryScopeService,
  );
  return source;
}

function query(view: SourceListQuery['view']): SourceListQuery {
  return { view, owner: null, cutoffAt: new Date(), after: null, typeIndex: JOB_TYPES.indexOf('text-index'), limit: 10 };
}

const manager: JobViewer = { user: user([Permission.ManageLibraries]), access: { own: false, all: true } };

describe('TextIndexJobSource', () => {
  it('is for library managers only', () => {
    const source = setup(RUN, null);
    expect(source.access(user([Permission.ManageLibraries]))).toEqual({ own: false, all: true });
    expect(source.access(user([]))).toEqual({ own: false, all: false });
  });

  it('shows the running pass in Queue with how far it has got', async () => {
    const source = setup(RUN, LAST);
    const [row] = await source.list(query('queue'), manager);
    expect(row?.item).toMatchObject({ shape: 'queue', status: 'running', done: 40, total: 300, extra: { failed: 1 } });
    expect(await source.counts({ owner: null, cutoffAt: new Date() }, manager)).toMatchObject({ queue: 1, running: 1 });
  });

  it('shows the last finished pass in History and nothing in Failed', async () => {
    const source = setup(null, LAST);
    expect(await source.list(query('queue'), manager)).toEqual([]);
    expect(await source.list(query('failed'), manager)).toEqual([]);
    const [row] = await source.list(query('history'), manager);
    expect(row?.item).toMatchObject({ status: 'completed', done: 100, finishedAt: '2026-12-05T14:05:00.000Z' });
    expect(await source.counts({ owner: null, cutoffAt: new Date() }, manager)).toMatchObject({ queue: 0, running: 0 });
  });

  it('names the book being read only to a manager who can reach its library', async () => {
    const rows = await setup(RUN, null).list(query('queue'), manager);
    expect((await setup(RUN, null, [2]).describe(rows, manager)).get('run')?.byline).toBe('Gilead');
    expect((await setup(RUN, null, []).describe(rows, manager)).get('run')?.byline).toBeNull();
  });

  it('lists nothing for a read of one account alone', async () => {
    const source = setup(RUN, LAST);
    expect(await source.list({ ...query('queue'), owner: { id: 1, ownerless: false } }, manager)).toEqual([]);
  });
});
