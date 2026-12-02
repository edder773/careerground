import { describe, expect, it } from 'vitest';
import { getKoreanDispatchDecision } from './korean-business-day.mjs';

describe('Korean regular public holidays', () => {
  it.each([
    ['2026-05-01', '노동절'],
    ['2026-07-17', '제헌절'],
    ['2027-01-01', '신정'],
    ['2027-02-08', '설날 연휴'],
    ['2027-02-09', '설날 대체공휴일'],
    ['2027-03-01', '삼일절'],
    ['2027-05-03', '노동절 대체공휴일'],
    ['2027-05-05', '어린이날'],
    ['2027-05-13', '부처님오신날'],
    ['2027-07-19', '제헌절 대체공휴일'],
    ['2027-08-16', '광복절 대체공휴일'],
    ['2027-09-14', '추석 연휴'],
    ['2027-09-15', '추석'],
    ['2027-09-16', '추석 연휴'],
    ['2027-10-04', '개천절 대체공휴일'],
    ['2027-10-11', '한글날 대체공휴일'],
    ['2027-12-27', '기독탄신일 대체공휴일'],
  ])('blocks %s (%s)', (dateKey, holidayName) => {
    expect(getKoreanDispatchDecision(new Date(`${dateKey}T08:00:00+09:00`))).toEqual({
      shouldSend: false,
      reason: 'public-holiday',
      holidayName,
      dateKey,
    });
  });

  it.each([
    '2027-01-04',
    '2027-01-05',
    '2027-05-04',
    '2027-07-16',
    '2027-08-13',
    '2027-09-13',
    '2027-10-05',
    '2027-12-24',
    '2027-12-28',
  ])('allows an ordinary weekday on %s', (dateKey) => {
    expect(getKoreanDispatchDecision(new Date(`${dateKey}T08:00:00+09:00`))).toEqual({
      shouldSend: true,
      dateKey,
    });
  });

  it('still blocks an unsupported year', () => {
    expect(getKoreanDispatchDecision(new Date('2028-01-04T08:00:00+09:00'))).toEqual({
      shouldSend: false,
      reason: 'holiday-calendar-unavailable',
      dateKey: '2028-01-04',
    });
  });
});
