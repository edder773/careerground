import { describe, expect, it } from 'vitest';
import { duplicateJobReason } from '../../deployment/sites/job-dedup.ts';

const job = (companyName, title, sourceUrl, deadlineAt, itRole) => ({
  companyName,
  title,
  sourceUrl,
  deadlineAt,
  ...(itRole ? { itRole } : {}),
});

// Evidence-backed cross-site representations of the six overlapping public
// postings in the independently collected 2026-12-01-A6 and 12-02 batches.
const pairs = [
  [
    job(
      '한국수자원공사',
      '한국수자원공사 2026년 하반기 AI체험형 인턴 채용공고',
      'https://lab.incruit.com/jobs/2611190003008',
      '2026-12-04T14:00:00+09:00',
      'AI, 전산',
    ),
    job(
      '한국수자원공사',
      '2026년 하반기 AI 체험형 인턴 채용',
      'https://www.work24.go.kr/wk/a/b/1500/empDetailAuthView.do?infoTypeCd=OEW&infoTypeGroup=tb_workinfoopen&wantedAuthNo=186478',
      '2026-12-04T14:00:00+09:00',
      'AI, 전산',
    ),
  ],
  [
    job(
      'NAVER Cloud',
      '음성 AI 기술 연구 (체험형 인턴)',
      'https://inthiswork.com/archives/425548',
      '2026-12-09T18:00:00+09:00',
    ),
    job(
      '네이버클라우드',
      '[NAVER Cloud] 음성 AI 기술 연구 (체험형 인턴) 채용',
      'https://recruit.navercloudcorp.com/rcrt/view.do?annoId=30005768&lang=ko',
      '2026-12-09T18:00:00+09:00',
    ),
  ],
  [
    job(
      '롯데정보통신(주)',
      '2026년 12월 롯데이노베이트 신입사원 채용 일반전형',
      'https://jlab.incruit.com/jobs/2612010004881',
      '2026-12-14T18:00:00+09:00',
      'Software (K-7 IS팀), Software (백화점IS팀), Software (GRS IS팀), Software(물산IS담당), Software(지주IS팀), 웹서비스 개발(SI 2팀), 표준기술 설계/개발(SI기술팀)',
    ),
    job(
      '롯데이노베이트',
      '2026년 12월 신입사원 채용 일반전형',
      'https://recruit.lotte.co.kr/apply/announcement/detail/22001982',
      '2026-12-14T18:00:00+09:00',
      'Software, 웹서비스 개발, 표준기술 설계/개발',
    ),
  ],
  [
    job(
      '네이버웹툰',
      '[2027 상반기 채용연계형 인턴십] AI Researcher',
      'https://inthiswork.com/archives/424227',
      '2026-12-06T23:59:00+09:00',
    ),
    job(
      '네이버웹툰',
      '[2027 상반기 채용연계형 인턴십] AI Researcher 채용',
      'https://recruit.webtoonscorp.com/rcrt/view.do?annoId=30005757',
      '2026-12-06T23:59:00+09:00',
    ),
  ],
  [
    job(
      '네이버웹툰',
      '[2027 상반기 채용연계형 인턴십] Search Intelligence Engineer',
      'https://inthiswork.com/archives/424224',
      '2026-12-06T23:59:00+09:00',
    ),
    job(
      '네이버웹툰',
      '[2027 상반기 채용연계형 인턴십] Search Intelligence Engineer 채용',
      'https://recruit.navercorp.com/rcrt/view.do?annoId=30005756&lang=ko',
      '2026-12-06T23:59:00+09:00',
    ),
  ],
  [
    job(
      '캐논코리아',
      '2026년 12월 신입사원 채용 인턴전형(채용연계형)',
      'https://secure.jasoseol.com/recruit/107454',
      '2026-12-15T18:00:00+09:00',
      'IT개발운영, 솔루션개발, 연구개발(S/W)',
    ),
    job(
      '캐논코리아',
      '2026년 12월 신입사원 채용 인턴전형(채용연계형)',
      'https://recruit.lotte.co.kr/apply/announcement/detail/22012966',
      '2026-12-15T18:00:00+09:00',
      'IT개발운영 / 솔루션개발 / 연구개발(S/W)',
    ),
  ],
];

describe('cross-batch posting identity', () => {
  it.each(pairs)('recognizes both source directions for $0.companyName', (left, right) => {
    expect(duplicateJobReason(left, right)).not.toBeNull();
    expect(duplicateJobReason(right, left)).not.toBeNull();
  });
  it('keeps the two distinct NAVER Webtoon intern roles', () => {
    expect(duplicateJobReason(pairs[3][0], pairs[4][1])).toBeNull();
    expect(duplicateJobReason(pairs[4][1], pairs[3][0])).toBeNull();
  });
  it('keeps different jobs or recruitment periods at the same employers', () => {
    expect(
      duplicateJobReason(pairs[0][0], {
        ...pairs[0][1],
        sourceUrl: 'https://www.work24.go.kr/wk/a/b/1500/empDetailAuthView.do?wantedAuthNo=186479',
        title: '2026년 하반기 수자원 관리 경력 채용',
        itRole: '수자원 관리',
      }),
    ).toBeNull();
    expect(
      duplicateJobReason(pairs[1][0], {
        ...pairs[1][1],
        sourceUrl: 'https://recruit.navercloudcorp.com/rcrt/view.do?annoId=30005769&lang=ko',
        title: '[NAVER Cloud] 영상 AI 연구 (체험형 인턴) 채용',
      }),
    ).toBeNull();
    expect(
      duplicateJobReason(pairs[2][0], {
        ...pairs[2][1],
        sourceUrl: 'https://recruit.lotte.co.kr/apply/announcement/detail/22001983',
        title: '2027년 1월 신입사원 채용 일반전형',
        deadlineAt: '2027-01-14T18:00:00+09:00',
      }),
    ).toBeNull();
  });
});
