import type { SearchStatusResponse } from '@bhoomojini/shared';
import { describe, expect, it } from 'vitest';
import { formatElapsed, progressPercent, resultAsText } from './format';
import { clearRecent, loadRecent, rememberSearch } from './storage';

const memoryStorage = () => {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
};

const search = (n: number, applicationNumber = `10000000${n}`): SearchStatusResponse => ({
  searchId: `00000000-0000-4000-8000-00000000000${n}`,
  status: 'RUNNING',
  message: '',
  query: { applicationNumber, districtCode: '23', talukCode: '6', fromDate: '2026-02-02', toDate: '2026-07-08' },
  surveyorsChecked: 0,
  totalSurveyors: null,
  requestsMade: 0,
  cacheHits: 0,
  skippedRecords: 0,
  elapsedMs: 0,
  createdAt: '2026-07-01T00:00:00.000Z',
});

describe('formatting', () => {
  it('builds the copyable result text', () => {
    const text = resultAsText({
      applicationNumber: '0023060226995752',
      surveyor: 'VINODBK',
      applicationType: 'TR',
      allottedDate: '25/06/2026',
      surveyDate: null,
      district: 'ಹಾಸನ',
      taluk: 'ಅರಕಲಗೂಡು',
    });
    expect(text).toContain('Application number: 0023060226995752');
    expect(text).toContain('Surveyor: VINODBK');
    expect(text).toContain('Survey date: —');
    expect(text.split('\n')).toHaveLength(7);
  });

  it('computes progress, including the unknown and empty cases', () => {
    expect(progressPercent({ surveyorsChecked: 0, totalSurveyors: null })).toBeNull();
    expect(progressPercent({ surveyorsChecked: 11, totalSurveyors: 44 })).toBe(25);
    expect(progressPercent({ surveyorsChecked: 0, totalSurveyors: 0 })).toBe(100);
  });

  it('formats elapsed time', () => {
    expect(formatElapsed(4200)).toBe('4s');
    expect(formatElapsed(125000)).toBe('2m 05s');
  });
});

describe('recent searches', () => {
  it('keeps the latest five, newest first, one per application number', () => {
    const storage = memoryStorage();
    for (let n = 1; n <= 7; n += 1) rememberSearch(search(n), storage);
    rememberSearch({ ...search(8, '100000005'), status: 'FOUND' }, storage);

    const recent = loadRecent(storage);
    expect(recent).toHaveLength(5);
    expect(recent[0]).toMatchObject({ applicationNumber: '100000005', status: 'FOUND' });
    expect(recent.filter((r) => r.applicationNumber === '100000005')).toHaveLength(1);
  });

  it('survives corrupted or unavailable storage', () => {
    const storage = memoryStorage();
    storage.setItem('bhoomojini:recent-searches:v1', '{not json');
    expect(loadRecent(storage)).toEqual([]);
    storage.setItem('bhoomojini:recent-searches:v1', JSON.stringify([{ searchId: 'x' }, null, 3]));
    expect(loadRecent(storage)).toEqual([]);
    expect(loadRecent(null)).toEqual([]);
    clearRecent(storage);
  });
});
