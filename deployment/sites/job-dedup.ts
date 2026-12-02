export type ComparableJob = {
  companyName: string;
  title: string;
  applicationStartAt?: string | null;
  deadlineAt?: string | null;
  sourceUrl?: string | null;
  itRole?: string | null;
};

export type JobDuplicateReason =
  | 'same-source'
  | 'equivalent-title'
  | 'shared-campaign-role'
  | 'umbrella-campaign'
  | 'daangn-builder-campaign';

export type JobDigestIdentity = {
  companyKey: string;
  campaignKey: string;
  roleKey: string;
  umbrella: boolean;
};

const titleStopWords = new Set([
  '및',
  '관련',
  '채용',
  '모집',
  '공고',
  '신입',
  '신입채용',
  '신입사원',
  '경력',
  '경력사원',
  '신입행원',
  '대졸신입',
  '대졸신입사원',
  '인턴',
  '인턴십',
  '채용형',
  '채용연계형',
  '수시채용',
  '공개채용',
  '상반기',
  '하반기',
  '상시',
  '부문',
  '부문별',
  '직군',
  '직무',
  '학사',
  '석',
  '석사',
  '박사',
  '석박사',
]);

const roleNoiseWords = new Set([
  ...titleStopWords,
  '담당자',
  '담당',
  '경력무관',
  '대졸',
  '연구원',
  '정규직',
  '계약직',
  '전환형',
  '학사',
  '석',
  '석사',
  '박사',
  '석박사',
]);

const compact = (value: string) =>
  value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/주식회사/g, '')
    .replace(/\(주\)|㈜/g, '')
    .replace(/[^0-9a-z가-힣]/g, '');

const canonicalCompanyAliases = new Map<string, string>([
  // Corporate form shown on the Saramin mirror of the same recruiting campaign.
  ['네이버웹툰', 'naver-webtoon'],
  ['네이버웹툰유', 'naver-webtoon'],
  // Same employer shown in English on mirrors and Korean on its own ATS.
  ['navercloud', 'naver-cloud'],
  ['네이버클라우드', 'naver-cloud'],
  // The same legal employer's former and current recruiting names.
  ['롯데정보통신', 'lotte-innovate'],
  ['롯데이노베이트', 'lotte-innovate'],
  // Brand and legal employer shown together on the campaign listings.
  // https://linkareer.com/company-info/67/recruit
  ['당근마켓', '당근'],
  // Korean legal name and English brand: https://www.fasoo.ai/about-us
  ['파수에이아이', 'fasoo-ai'],
  ['파수ai', 'fasoo-ai'],
  ['fasooai', 'fasoo-ai'],
  ['넥슨', 'nexon'],
  ['넥슨코리아', 'nexon'],
  ['nexon', 'nexon'],
  ['nexonkorea', 'nexon'],
  ['lg에너지솔루션', 'lg-energy-solution'],
  ['엘지에너지솔루션', 'lg-energy-solution'],
  ['lgenergysolution', 'lg-energy-solution'],
  ['미래에셋자산운용', 'mirae-asset-global-investments'],
  ['miraeassetglobalinvestments', 'mirae-asset-global-investments'],
  ['우리은행', 'woori-bank'],
  ['wooribank', 'woori-bank'],
  ['농협은행', 'nh-bank'],
  ['nh농협은행', 'nh-bank'],
  // Legal name and brand: https://www.imfnsec.com/company_info/ci.jsp
  ['아이엠증권', 'im-securities'],
  ['im증권', 'im-securities'],
  ['서울주택도시공사', 'sh-seoul-housing'],
  ['서울주택도시개발공사', 'sh-seoul-housing'],
  ['한솔피엔에스', 'hansol-pns'],
  ['한솔pns', 'hansol-pns'],
  ['한솔pnsit', 'hansol-pns'],
  ['sk브로드밴드', 'sk-broadband'],
  ['에스케이브로드밴드', 'sk-broadband'],
  ['국민은행', 'kb-kookmin-bank'],
  ['kb국민은행', 'kb-kookmin-bank'],
  ['kbkookminbank', 'kb-kookmin-bank'],
  ['넛지헬스케어', 'nudge-healthcare'],
  ['너지', 'nudge-healthcare'],
  ['nudgehealthcare', 'nudge-healthcare'],
  ['kt', 'kt'],
  ['케이티', 'kt'],
  ['ibk', 'ibk-bank'],
  ['ibk기업은행', 'ibk-bank'],
  ['기업은행', 'ibk-bank'],
  ['중소기업은행', 'ibk-bank'],
  ['중소기업은행ibk기업은행', 'ibk-bank'],
  // Korean and English company names: https://englishdart.fss.or.kr/dsbc001/selectPopup.ax?selectKey=01528327
  ['엘에스아이티씨', 'ls-itc'],
  ['lsitc', 'ls-itc'],
]);

export function jobCompanyKey(value: string) {
  const normalized = compact(value)
    .replace(/코퍼레이션$/u, '')
    .replace(/컴퍼니$/u, '')
    .replace(/corporation$|company$|corp$|inc$/u, '');
  return canonicalCompanyAliases.get(normalized) || normalized;
}

const normalizedTitle = (value: string) =>
  value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\bai(?=체험형)/giu, 'ai ')
    .replace(/\boms\b/gu, ' 주문관리시스템 ')
    .replace(/주문\s*관리\s*시스템/gu, '주문관리시스템')
    .replace(/(^|\s)개발본부(?=\s|$)/gu, '$1개발자')
    .replace(/공개\s+채용/gu, '공개채용')
    .replace(/it\s*개발/gu, 'it 개발')
    .replace(/([a-z0-9+#])(?:부문|분야)/giu, '$1 부문')
    .replace(
      /(devops)\s*엔지니어링팀(?=\s+정규직\s*전환형\s*인턴(?:십)?(?:\s*(?:채용|모집))?\s*$)/giu,
      '$1 엔지니어',
    )
    .replace(/s\s*\/\s*w/gu, 'sw');

const rawTitleTokens = (value: string) =>
  normalizedTitle(value)
    .replace(/[^0-9a-z가-힣+#]+/gu, ' ')
    .trim()
    .split(/\s+/u)
    .filter(Boolean);

const comparableTokenVariants = (tokens: string[]) => {
  const variants = [...tokens];
  for (let index = 0; index < tokens.length - 1; index += 1) {
    const left = tokens[index]!;
    const right = tokens[index + 1]!;
    if (/^[a-z][a-z0-9+#]*$/iu.test(left) && /^[a-z][a-z0-9+#]*$/iu.test(right)) {
      variants.push(`${left}${right}`);
    }
  }
  return [...new Set(variants)];
};

const kstDayFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const dateKey = (value?: string | null) => {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value.slice(0, 10);
  return kstDayFormatter.format(parsed);
};

const companyTokens = (job: ComparableJob) => {
  const tokens = [
    compact(job.companyName),
    jobCompanyKey(job.companyName),
    ...rawTitleTokens(job.companyName).map(compact),
  ].filter(Boolean);
  return new Set([...tokens, ...tokens.map((token) => `${token}그룹`)]);
};

const meaningfulTitleTokens = (job: ComparableJob) => {
  const excludedCompanyTokens = companyTokens(job);
  // A company label and its parent-group label are not specialist role names.
  const title = job.title.replace(/\[([^\]]+)\]/gu, (label, company: string) =>
    jobCompanyKey(company) === jobCompanyKey(job.companyName) ? ' ' : label,
  );
  return rawTitleTokens(title).filter((token) => {
    const normalized = compact(token);
    return (
      normalized &&
      !excludedCompanyTokens.has(normalized) &&
      jobCompanyKey(token) !== jobCompanyKey(job.companyName) &&
      !/그룹$/u.test(token) &&
      !titleStopWords.has(token) &&
      !/^20\d{2}년?$/u.test(token) &&
      !/^(?:0?[1-9]|1[0-2])월$/u.test(token) &&
      !/^[1-4]분기$/u.test(token)
    );
  });
};

const namedCampaignTokens = (job: ComparableJob) =>
  meaningfulTitleTokens(job).filter(
    (token) =>
      /토리얼$/u.test(token) || /공채$/u.test(token) || /recruit|recruitment|campus/iu.test(token),
  );

const roleTokens = (job: ComparableJob) => {
  const campaigns = new Set(namedCampaignTokens(job));
  return meaningfulTitleTokens(job).filter(
    (token) => !roleNoiseWords.has(token) && !campaigns.has(token),
  );
};

const recruitmentWindowKey = (job: ComparableJob) => {
  const start = dateKey(job.applicationStartAt) || 'open';
  const deadline = dateKey(job.deadlineAt) || 'rolling';
  return `${start}:${deadline}`;
};

const campaignEditionTokens = (job: ComparableJob) => {
  const title = normalizedTitle(job.title);
  return {
    years: new Set(title.match(/20\d{2}/gu) || []),
    periods: new Set(title.match(/(?:상|하)반기|[1-4]분기/gu) || []),
  };
};

const hasConflictingCampaignEdition = (left: ComparableJob, right: ComparableJob) => {
  const leftTokens = campaignEditionTokens(left);
  const rightTokens = campaignEditionTokens(right);
  // Internship mirrors can name either the application year or the following activity year.
  // Only that adjacent pair with the exact same closing day may share a campaign.
  const deadline = dateKey(left.deadlineAt);
  const deadlineYear = Number(deadline?.slice(0, 4));
  const activityYearMirror =
    Boolean(deadline && deadline === dateKey(right.deadlineAt)) &&
    [left, right].every((job) => /채용\s*연계형\s*인턴(?:십)?/u.test(normalizedTitle(job.title))) &&
    leftTokens.years.size === 1 &&
    rightTokens.years.size === 1 &&
    [...leftTokens.years, ...rightTokens.years].every(
      (year) => Number(year) === deadlineYear || Number(year) === deadlineYear + 1,
    );
  const yearConflict =
    leftTokens.years.size > 0 &&
    rightTokens.years.size > 0 &&
    intersection(leftTokens.years, rightTokens.years).length === 0 &&
    !activityYearMirror;
  const periodConflict =
    leftTokens.periods.size > 0 &&
    rightTokens.periods.size > 0 &&
    intersection(leftTokens.periods, rightTokens.periods).length === 0;
  return yearConflict || periodConflict;
};

const dayDistance = (left: string | null, right: string | null) => {
  if (!left || !right) return null;
  return Math.abs(Date.parse(`${left}T00:00:00Z`) - Date.parse(`${right}T00:00:00Z`)) / 86_400_000;
};

const titleLooksUmbrella = (job: ComparableJob, roles: string[]) => {
  const title = normalizedTitle(job.title);
  if (/전\s*(부문|직군)|부문별|관련\s*직무|직군\s*포함/gu.test(title)) return true;
  if (/(?:신입|신규)?직원[^\n]{0,24}채용/u.test(title)) return true;
  if (/(신입(?:사원|행원)?\s*채용|공채|공개채용|수시채용)/u.test(title)) {
    // Development is an activity within one role, not an additional domain.
    const broadDomains = new Set(
      roles.filter((token) => ['it', 'sw', 'ai', 'tech', '데이터'].includes(token)),
    );
    if (broadDomains.size >= 2) return true;
    // A campaign naming only general IT work also covers its detailed IT mirror.
    if (roles.length === 1 && roles[0] === 'it') return true;
  }
  return roles.length === 0;
};

const normalizedSourceUrl = (value?: string | null) => {
  if (!value) return '';
  try {
    const url = new URL(value);
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) {
      if (/^utm_/iu.test(key)) url.searchParams.delete(key);
    }
    url.hostname = url.hostname.toLowerCase();
    url.pathname = url.pathname.replace(/\/+$/u, '') || '/';
    return url.toString();
  } catch {
    return value.trim().toLowerCase();
  }
};

export function jobDigestIdentity(job: ComparableJob): JobDigestIdentity {
  const companyKey = jobCompanyKey(job.companyName);
  const campaignNames = namedCampaignTokens(job).sort();
  const roles = [
    ...new Set(comparableTokenVariants(roleTokens(job)).map(compact).filter(Boolean)),
  ].sort();
  const umbrella = titleLooksUmbrella(job, roles);
  return {
    companyKey,
    campaignKey: [
      companyKey,
      recruitmentWindowKey(job),
      campaignNames.length ? campaignNames.join('+') : 'unnamed',
    ].join('|'),
    roleKey: umbrella ? '*' : roles.join('+') || '*',
    umbrella,
  };
}

// Group coverage is taken only from companies explicitly named in the original
// public IT field. A member's posting never covers the entire group in reverse.
const groupMemberKeys = (job: ComparableJob) =>
  /그룹$/u.test(compact(job.companyName)) && jobDigestIdentity(job).umbrella
    ? [
        ...new Set(
          [...String(job.itRole || '').matchAll(/\[([^\]]+)\]/gu)]
            .map((match) => jobCompanyKey(match[1]!))
            .filter(Boolean),
        ),
      ]
    : [];

export const jobComparisonCompanyKeys = (job: ComparableJob) => [
  jobCompanyKey(job.companyName),
  ...groupMemberKeys(job),
];

const sameRecruitmentWindow = (left: ComparableJob, right: ComparableJob) => {
  if (hasConflictingCampaignEdition(left, right)) return false;
  const leftDeadline = dateKey(left.deadlineAt);
  const rightDeadline = dateKey(right.deadlineAt);
  const leftStart = dateKey(left.applicationStartAt);
  const rightStart = dateKey(right.applicationStartAt);
  const startDistance = dayDistance(leftStart, rightStart);
  const deadlineDistance = dayDistance(leftDeadline, rightDeadline);
  if (leftDeadline && rightDeadline) {
    // Aggregators sometimes expose the announcement date while the official source exposes the
    // actual application opening date. A matching deadline and campaign edition are therefore a
    // stronger signal than a small start-date discrepancy. The title/role checks below still
    // prevent distinct specialist roles from being collapsed.
    if (leftDeadline === rightDeadline) return startDistance === null || startDistance <= 7;
    if (startDistance !== null && startDistance <= 1 && deadlineDistance !== null) {
      return deadlineDistance <= 31;
    }
    return (
      startDistance !== null &&
      startDistance <= 7 &&
      deadlineDistance !== null &&
      deadlineDistance <= 7
    );
  }
  if (Boolean(leftDeadline) !== Boolean(rightDeadline)) {
    return startDistance !== null && startDistance <= 1;
  }
  return startDistance !== null && startDistance <= 1;
};

const intersection = (left: Set<string>, right: Set<string>) =>
  [...left].filter((token) => right.has(token));

const equivalentTitles = (left: ComparableJob, right: ComparableJob) => {
  const leftTokens = new Set(comparableTokenVariants(meaningfulTitleTokens(left)).map(compact));
  const rightTokens = new Set(comparableTokenVariants(meaningfulTitleTokens(right)).map(compact));
  if (!leftTokens.size || !rightTokens.size) return false;
  const shared = intersection(leftTokens, rightTokens).length;
  const smallerSize = Math.min(leftTokens.size, rightTokens.size);
  const unionSize = new Set([...leftTokens, ...rightTokens]).size;
  return shared >= 1 && (shared / smallerSize >= 0.8 || shared / unionSize >= 0.72);
};

const sameRole = (left: JobDigestIdentity, right: JobDigestIdentity) => {
  if (left.roleKey === right.roleKey) return true;
  const leftTokens = new Set(left.roleKey.split('+'));
  const rightTokens = new Set(right.roleKey.split('+'));
  const shared = intersection(leftTokens, rightTokens).length;
  const smaller = Math.min(leftTokens.size, rightTokens.size);
  return smaller > 0 && shared / smaller >= 0.8;
};

// The broad posting links to a campaign containing three independently listed teams.
// https://careers.daangn.com/2027-product-builder-internship/
const daangnBuilderTeam = (job: ComparableJob): string | null | undefined => {
  const title = normalizedTitle(job.title);
  if (
    jobCompanyKey(job.companyName) !== '당근' ||
    !/software\s+engineer/u.test(title) ||
    !/backend/u.test(title)
  )
    return undefined;
  const team = title.match(
    /backend\s*\(채용전환형\)\s*[-–]\s*(피드\s*인프라|커뮤니티|나의\s*당근)\s*$/u,
  )?.[1];
  if (team) return team.replace(/\s/g, '');
  return /2027\s*당근\s*프로덕트\s*빌더\s*인턴십/u.test(title) &&
    /backend\s*\(채용전환형\)\s*$/u.test(title)
    ? null
    : undefined;
};

export function duplicateJobReason(
  candidate: ComparableJob,
  existing: ComparableJob,
): JobDuplicateReason | null {
  const candidateCompany = jobCompanyKey(candidate.companyName);
  if (!candidateCompany) return null;
  if (candidateCompany !== jobCompanyKey(existing.companyName)) {
    return groupMemberKeys(existing).includes(candidateCompany) &&
      sameRecruitmentWindow(candidate, existing)
      ? 'umbrella-campaign'
      : null;
  }
  const candidateUrl = normalizedSourceUrl(candidate.sourceUrl);
  const existingUrl = normalizedSourceUrl(existing.sourceUrl);
  if (candidateUrl && candidateUrl === existingUrl) return 'same-source';
  if (!sameRecruitmentWindow(candidate, existing)) return null;
  const candidateBuilderTeam = daangnBuilderTeam(candidate);
  const existingBuilderTeam = daangnBuilderTeam(existing);
  if (
    candidateBuilderTeam !== undefined &&
    existingBuilderTeam !== undefined &&
    dateKey(candidate.deadlineAt) === '2026-12-06' &&
    /2027\s*당근\s*프로덕트\s*빌더\s*인턴십/u.test(
      normalizedTitle(candidate.title) + ' ' + normalizedTitle(existing.title),
    ) &&
    dateKey(candidate.deadlineAt) === dateKey(existing.deadlineAt)
  ) {
    if (candidateBuilderTeam && existingBuilderTeam && candidateBuilderTeam !== existingBuilderTeam)
      return null;
    return 'daangn-builder-campaign';
  }
  if (equivalentTitles(candidate, existing)) return 'equivalent-title';
  const candidateIdentity = jobDigestIdentity(candidate);
  const existingIdentity = jobDigestIdentity(existing);
  if (candidateIdentity.umbrella || existingIdentity.umbrella) return 'umbrella-campaign';
  if (sameRole(candidateIdentity, existingIdentity)) return 'shared-campaign-role';
  return null;
}
