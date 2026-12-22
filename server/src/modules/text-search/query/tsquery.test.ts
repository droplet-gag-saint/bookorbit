import { andTsQuery, idf, leaveOut, notTsQuery, orTsQuery, tsqueryLexemes } from './tsquery';

describe('tsquery text', () => {
  it('reads the lexemes Postgres printed, quotes and all', () => {
    expect(tsqueryLexemes("'broken' <5> 'one' <-> 'thing' <2> 'doesn'")).toEqual(['broken', 'one', 'thing', 'doesn']);
    expect(tsqueryLexemes("'o''brien'")).toEqual(["o'brien"]);
    expect(tsqueryLexemes('')).toEqual([]);
  });

  it('combines parts and drops empty ones', () => {
    expect(andTsQuery(["'frog'", '', "'plagu'"])).toBe("( 'frog' ) & ( 'plagu' )");
    expect(orTsQuery(["'lutnick'"])).toBe("( 'lutnick' )");
    expect(notTsQuery("'astrophag'")).toBe("!( 'astrophag' )");
  });
});

describe('leaveOut', () => {
  it('lists every way of leaving k items out, keeping their order', () => {
    expect(leaveOut(['a', 'b', 'c'], 1)).toEqual([
      ['b', 'c'],
      ['a', 'c'],
      ['a', 'b'],
    ]);
    expect(leaveOut(['a', 'b', 'c', 'd'], 2)).toHaveLength(6);
    expect(leaveOut(['a', 'b'], 0)).toEqual([['a', 'b']]);
  });
});

describe('idf', () => {
  it('weighs rare words above common ones', () => {
    expect(idf(57_000, 3)).toBeGreaterThan(idf(57_000, 3_000));
    expect(idf(57_000, 57_000)).toBeGreaterThan(0);
    expect(idf(10, 5_000)).toBeGreaterThan(0);
  });
});
