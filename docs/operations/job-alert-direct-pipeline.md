# 채용공고 알리미: 수집 → 검증 → 테스트 → 확인 → 다음날 운영

모든 시각은 Asia/Seoul이다. 이 절차가 기존 HQ, v5 병행 발송과 07:45 발송 신호를 대체한다. 기존 발송 신호 예약은 중지하고 `daily-slack-digest.yml`, `careerground-v5-handoff.yml`은 비활성 상태로 유지한다.

| 단계              | 실행 주체                           | 조건과 결과                                                                                                          |
| ----------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 평일 18:00        | ChatGPT 수집 P1–P5                  | 오늘 날짜의 수집 결과를 Drive에 저장·재읽기하고 `[JOB-ALERT][날짜][collector-N]` Issue로 제출                        |
| 평일 20:00        | ChatGPT 검증기 1–3                  | `job-alert-data/pending/오늘날짜.json` 원문을 검증하고 같은 날짜의 reviewer Issue로 제출                             |
| 평일 21:00        | GitHub Actions `job-alert-test.yml` | 수집 5개·검증 3개가 모두 있어야 실제 알리미를 테스트 채널에 발송                                                     |
| 평일 22:00        | Codex 예약 확인                     | Actions, 테스트 원장, Slack의 실제 알리미 메시지를 확인. 실패 원인 수정 후 개선본 재테스트. 정상 결과만 release 승인 |
| 다음 영업일 08:00 | GitHub Actions `job-alert.yml`      | 테스트·확인을 통과한 이전 날짜의 배치와 동일 코드로 운영 채널에 한 번 발송                                           |

운영 시작 날짜는 저장소 변수 `JOB_ALERT_PRODUCTION_START_DATE=2026-10-02`다. 운영과 테스트의 실제 Slack 전송은 대한민국 영업일에만 허용한다. 주말·공휴일·대체공휴일은 `force=true`로도 우회하지 못하며, 해당 연도의 휴일 달력이 없으면 전송하지 않는다. **10월 3일 개천절 발송 예외는 철회됐다. 10월 5일 대체공휴일에도 전송하지 않으며 다음 영업일은 10월 6일이다.** 날짜 근거는 [한국천문연구원 2026년 10월 달력](https://www.kasi.re.kr/file/1764661238731_1.pdf)이다. Mac은 토요일 강제 요청을 만들지 않고, 평일 공휴일에 요청이 시작되더라도 Actions의 휴일 검사에서 실제 전송을 차단한다. 18→20→21→22시 일정은 유지하고 운영은 다음 영업일 08시에만 발송한다. 운영 시작 날짜보다 이른 실행과 08:00 이전 실행도 `force`로 허용되지 않는다.

## 발송 경로와 기록

- 운영: `SLACK_WEBHOOK_URL`, `job-alert-data/ledger.json`.
- 테스트: **별도 채널에 연결한** `SLACK_TEST_WEBHOOK_URL`, `job-alert-test-data/ledger.json` 및 `results/<배치날짜>.json`. 운영 Webhook으로 대체하지 않는다.
- 검증기 제출은 같은 날짜·시도의 수집 1~5 슬롯이 모두 저장된 뒤에만 접수한다. 수집이 빠졌을 때 제출한 빈 목록도 검증 완료로 저장하지 않으며, 누락 수집 복구 후 실제 원문을 검증해 다시 제출한다.
- 수집/검증 Issue는 자기 제출 파일을 저장한 뒤 해당 배치 날짜의 pending을 갱신한다. Issue 도착 또는 `[send]` Issue로는 Slack을 보내지 않는다.
- 테스트는 운영의 기발송 공고 기준선을 읽어 별도 임시 디렉터리에서 실행한다. 운영 원장과 운영 pending 파일을 수정하지 않는다. 테스트 중복 방지는 수집 배치별 `results/<배치날짜>.json`으로 판단하므로 오전 복구 테스트가 같은 날 저녁의 다른 배치 테스트를 막지 않는다.
- 정상 테스트는 `SENT`, 검증 3개, 검증 대기 0건, 수집 배치 fingerprint, 코드 SHA, Actions run ID를 남긴다. 모의 전송과 미리보기는 운영 승인 근거가 될 수 없다.
- 22시 실제 Slack 수신 확인 후 `mode=release` 실행이 `releases/<배치날짜>.json`에 `READY`를 기록한다. 배치 내용이나 코드가 바뀌면 재테스트와 재승인이 필요하다. 이미 보낸 테스트가 단순 재실행으로 새 코드의 성공 기록으로 바뀌지 않는다.
- 운영은 `JOB_ALERT_LIVE=true`, 운영 시작 날짜, 08:00 이후, 이전 날짜 배치, 수집 5개·검증 3개, 일치하는 release를 모두 요구한다. 운영 원장에 이미 발송 또는 수신 불확실 기록이 있는 배치는 다시 사용하지 않는다.

Slack 메시지에는 마감 전의 비상시 공고 가운데 3개 검증기의 **2개 이상**이 통과시킨 공고를 싣는다. 링크·회사·마감일·IT 분야는 수집 당시 객체를 유지한다. 기발송 및 사이트 간 중복, 마감, 지원 대상 제한 공고를 코드로 제외한다. 코딩 문제 조회 실패는 채용 발송을 막지 않는다. 수집·검증이 정상 완료된 빈 배치도 “새로 알릴 공고 없음”을 보내 실제 동작과 수신을 확인할 수 있다.

정기 테스트의 기본 배치는 가장 최근 평일 21:00 KST 슬롯의 날짜로 정한다. 자정을 넘겨 지연 실행돼도 실행일의 아직 수집하지 않은 배치로 바꾸지 않는다. 명시한 수동 복구 배치와 수동 테스트의 오늘 날짜 기본값은 그대로 유지한다. 이 날짜 선택은 실제 전송 시각의 주말·공휴일·시간 차단이나 수집 5개·검증 3개 조건을 완화하지 않는다.

## 같은 날짜의 수동 복구 배치

정기 A1 배치는 기존 `YYYY-MM-DD` 식별자를 유지한다. 사용자가 같은 날짜의 추가 복구를 명시한 경우에는 새 원본 수집부터 `attempt=2`, `runId=CG-YYYY-MM-DD-A2`를 사용하고, 제출·pending·테스트·승인은 `YYYY-MM-DD-A2`로 분리한다. A3 이상도 같은 규칙이다. A1 파일을 이름만 바꾸거나 빈 목록을 만들어 복구하지 않는다. 추가 시도의 파일명이 이미 있으면 전체 원본을 읽어 확인하고 중복 생성하지 않는다. 원본 날짜는 실제 수집을 시작한 KST 날짜를 기록하며 과거 날짜로 다시 붙이지 않는다.

예를 들어 `[JOB-ALERT][2026-10-13-A2][collector-1]`과 `[JOB-ALERT][2026-10-13-A2][reviewer-1]`은 `batches/2026-10-13-A2/`에 저장된다. 검증 대상은 `pending/2026-10-13-A2.json`이며, 테스트와 승인에는 `batch_date=2026-10-13-A2`를 지정한다. regular 예약 프롬프트·시각은 이 수동 복구 때문에 바꾸지 않는다. 수동 복구를 정기 실행 전에 요청할 때도 A2 이상의 별도 식별자를 사용하여 당일 A1 수집·검증·테스트를 닫지 않는다.

운영의 날짜 판단은 식별자의 앞 10자리 실제 수집 날짜로 한다. 추가 시도 역시 수집 5개·검증 3개·같은 코드와 fingerprint의 READY, 다음 영업일 08시 이후, 실제 기발송 공고 제외 조건을 모두 요구한다. 이미 운영 발송하거나 수신 불확실 상태로 종료된 배치의 제출 파일은 Issue 편집·중복 제출로 덮어쓰지 않는다. 다른 추가 시도의 완료는 정기 배치의 완료로 간주하지 않는다. Issue 처리가 자정을 넘어가도 명시한 복구 pending만 갱신하고 다음 날짜의 pending을 덮어쓰지 않는다.

## 배치 계약

Issue 제목은 `[JOB-ALERT][YYYY-MM-DD][collector-1]` … `collector-5`, `reviewer-1` … `reviewer-3`다. 작성자는 OWNER/MEMBER/COLLABORATOR여야 한다. reviewer의 날짜를 최신 배치로 자동 바꾸지 않는다.

```json
{
  "jobs": [
    {
      "companyName": "회사명",
      "title": "신입 IT 공고",
      "sourceName": "Saramin",
      "sourceUrl": "https://example.com/job/1",
      "deadlineAt": "2026-10-15T23:59:00+09:00",
      "rolling": false,
      "careerScope": "NEW_GRAD_ONLY",
      "itRole": null
    }
  ]
}
```

날짜만 있는 마감은 당일 23:59 KST로 정규화한다. `itRole`은 통합 공채의 실제 IT 모집 분야이며 단일 IT 직무는 null이다. 빈 결과도 `jobs: []`로 제출한다. 형식 오류는 해당 공고만 제외하고 Issue에 이유를 보고한다. 검증기는 오늘 pending이 없으면 어제 배치로 대체하지 않는다.

```text
job-alert-data/
  ledger.json
  pending.json
  pending/<날짜>.json
  batches/<날짜>/collector-<N>.json
  batches/<날짜>/reviewer-<N>.json
job-alert-test-data/
  ledger.json                       테스트 전송 상태만 보관
  results/<날짜>.json               테스트 결과와 배치·코드 식별자
  releases/<날짜>.json              수신 확인 후 운영 승인
```

## 예약 지연 보조 장치

GitHub cron과 함께 Mac의 `scripts/operations/mac-job-alert-dispatch.py`가 실행 요청을 보낸다. 20:50에 테스트 Actions를 미리 시작해 내부에서 21:00까지 기다리고, 07:50에 운영 Actions를 미리 시작해 08:00까지 기다린다. 10월 2일부터 평일 오전 운영 요청을 허용하며 토요일 예외 요청은 만들지 않는다. 공휴일 전송 여부는 Actions의 공통 영업일 검사가 최종 결정한다. 최대 3회, 4분 간격으로 실행 요청을 보완하되 `SENT`/`UNCERTAIN`이면 멈춘다. 실제 Slack 전송과 중복 방지는 Actions가 담당한다.

Mac 보조 장치와 Codex 22시 확인은 컴퓨터가 켜져 있고 네트워크와 앱이 동작해야 한다. GitHub 실행 대기 때문에 실제 수신 시각은 늦어질 수 있다. prewarm은 그 지연을 줄이며 정확한 초 단위 도착을 보장하지 않는다.

## 수동 확인·개선

```bash
# 실제 테스트. batch_date는 확인할 수집 날짜다.
gh workflow run job-alert-test.yml -R edder773/careerground --ref main \
  -f mode=test -f batch_date=2026-10-02 -f dry_run=false -f force=false

# 코드나 배치를 개선한 후 테스트 채널에 다시 발송한다.
gh workflow run job-alert-test.yml -R edder773/careerground --ref main \
  -f mode=test -f batch_date=2026-10-02 -f dry_run=false -f retest=true

# Slack에서 실제 알리미 수신과 본문을 확인한 뒤 승인한다.
gh workflow run job-alert-test.yml -R edder773/careerground --ref main \
  -f mode=release -f batch_date=2026-10-02

gh variable set JOB_ALERT_PRODUCTION_START_DATE --body 2026-10-02 -R edder773/careerground

gh variable set JOB_ALERT_LIVE --body true -R edder773/careerground

# 영업일 07:50경 실행 요청. 실제 전송은 08:00 이후다.
gh workflow run job-alert.yml -R edder773/careerground --ref main \
  -f batch_date=2026-10-02 -f dry_run=false -f force=false -f hold_until_08=true
```

`UNCERTAIN`은 Slack이 받았을 수도 있는 상태다. 자동 재발송과 승인을 막는다. Slack 실제 수신과 Actions 로그를 먼저 확인하고, 오지 않은 것이 확인된 경우 해당 테스트 또는 운영 원장 기록을 수동 복구한다. 명확한 HTTP 오류는 성공으로 기록하지 않아 수정 후 재시도할 수 있다.

### 여러 승인 배치의 한 번 전송

각 배치의 현재 코드 기준 테스트 수신과 개별 `READY` 승인을 먼저 확인한다. 그다음 운영 대상일 08시의 공고를 한 메시지로 테스트한다. 예시 배치 ID와 날짜는 실제 대상에 맞게 바꾼다.

```bash
gh workflow run job-alert-test.yml -R edder773/careerground --ref main \
  -f mode=combined-test -f batch_dates=2026-12-01-A6,2026-12-02 \
  -f target_date=2026-12-03 -f dry_run=false -f force=false

# 실제 테스트 채널의 통합 결과를 확인한 뒤 별도로 승인한다.
gh workflow run job-alert-test.yml -R edder773/careerground --ref main \
  -f mode=combined-release -f target_date=2026-12-03
```

통합 결과와 승인은 test-state의 `combined-results/<운영일>.json` 및 `combined-releases/<운영일>.json`에 저장된다. 운영은 각 배치의 원문·개별 승인과 통합 테스트 지문, 운영 원장을 다시 대조한다. 08시 이후 만료 등으로 공고가 빠질 수 있지만 테스트에 없던 공고가 새로 들어가면 전송을 중단한다. 당일 통합 기록이 불일치하거나 수신이 불확실하면 단일 배치 지정으로도 우회할 수 없다.

운영은 Slack 호출 전에 원격 원장에 `CLAIMED`를 남긴다. 프로세스 중단으로 `CLAIMED`가 남았다면 Slack 실제 수신을 먼저 확인해야 한다. 이는 중복을 막지만 호출 전에 중단된 경우에도 자동 재시도를 막는다. 통합 테스트의 HTTP 오류 역시 수신 여부를 확인하기 전까지 `UNCERTAIN`으로 취급한다.

수집/검증 제출이 빠졌다면 해당 ChatGPT 작업의 Drive 결과·Issue·receive 실행을 확인한다. 이미 저장된 정상 결과로 누락된 제출만 복구하고 오늘 배치의 검증을 다시 수행한다. 운영 채널에서 테스트하거나 확인 전에 `READY`를 만들어 우회하지 않는다.

## 검증 명령

```bash
pnpm exec vitest run scripts/job-alert scripts/operations/hold-until-kst.test.mjs
python3 scripts/operations/mac_job_alert_dispatch_test.py
```

테스트는 가짜 공고와 모의 Webhook을 사용한다. 별도의 실제 테스트 통과 여부는 21시 Actions와 Slack 수신으로 판정한다.
