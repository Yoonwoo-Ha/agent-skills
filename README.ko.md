# Agent Skills

[English](README.md) · [에이전트 핑퐁 사용 안내](docs/agent-pingpong.ko.md)

코딩 에이전트용 스킬 모음입니다. `skills/` 아래에서 필요한 스킬 폴더만 골라 설치할 수 있습니다.

| 스킬 | 주요 기능 | 지원 환경 |
| --- | --- | --- |
| [에이전트 핑퐁](skills/agent-pingpong-ko/SKILL.md) | 두 에이전트가 합의할 때까지 토론하거나, 한쪽이 작업하고 다른 쪽이 결과를 검토합니다. | Linux의 Ovis |
| [에이전트 핸드오프](skills/agent-handoff-ko/SKILL.md) | 이미 열린 두 에이전트 탭이 장기 중계 없이 답변 전문을 서로 직접 넘깁니다. | Linux의 Ovis |
| [에이전트 카운슬](skills/agent-council-ko/SKILL.md) | 이미 열린 에이전트 탭 3~5개가 독립 의견, 익명 비평, 최종 입장을 내고 의장 탭이 종합합니다. | Linux의 Ovis |

## 에이전트 핑퐁

Ovis에서 검증한 비공식 커뮤니티 스킬입니다. 두 탭의 에이전트가 같은 파일을 읽고 쓸 수 있어야 하며 파일시스템이 하드 링크를 지원해야 합니다. 중계를 시작하는 환경에서 [Bun](https://bun.sh/)과 herdr-core 명령어 `hc`를 사용할 수 있어야 합니다. 내부 메시지와 종료 표시는 한국어입니다.

### 설치

한국어판과 [영어판](README.md) 중 하나를 선택하세요. 기존에 `agent-pingpong` 이름으로 한국어판을 설치했다면 그대로 사용할 수 있습니다. 같은 이름으로 다시 설치하면 영어판으로 바뀝니다. 한국어판을 새로 설치할 때는 아래 명령을 사용하세요.

Node.js와 Git이 설치된 환경에서 다음 명령을 실행하면 Codex의 모든 프로젝트에서 이 스킬을 사용할 수 있습니다. 기존 스킬을 수정해 사용 중이라면 먼저 백업하세요.

```sh
npx skills@1.11.0 add Yoonwoo-Ha/agent-skills --skill agent-pingpong-ko -a codex -g
```

수동으로 설치할 때는 [스킬 폴더](skills/agent-pingpong-ko)를 `~/.agents/skills/agent-pingpong-ko/`에 복사하세요. `SKILL.md`, `pingpong.ts`, 그리고 중계를 백그라운드로 실행하는 `pingpong-bg.sh`가 모두 필요합니다. 중계를 시작하는 에이전트에 설치하면 두 탭은 `hc`로 중계 메시지를 받습니다.

### 사용 예시

**기획**과 **검토**라는 이름의 에이전트 탭 두 개를 열고, 스킬이 설치된 아무 에이전트 세션에서 이렇게 요청하세요.

> 에이전트 핑퐁으로 ‘기획’ 탭과 ‘검토’ 탭이 배포 체크리스트에 ‘테스트 통과’만 있으면 충분한지 토론하게 해 줘. 추가할 항목 하나에 합의하고 이유를 한 문장으로 설명해 줘. 프로젝트 파일은 수정하지 마.

에이전트는 두 탭 사이에서 `pingpong-bg.sh`로 중계를 백그라운드에서 시작하므로, 그동안 두 탭과 계속 대화할 수 있습니다. 탭 이름이 없거나 모호하면 추측하지 않고 주소를 물어보며, 새 탭은 만들지 않습니다. 검토 탭이 직접 중계를 시작하면서 자기 주소로 한쪽을 맡을 수도 있습니다. 시작에 실패하면 에이전트는 `--a local`로 바꾸지 않고 그 결과를 보고합니다. 합의에 성공하면 `pingpong-bg.sh status`에 종료 코드 0이 표시되고 `final.md`에 항목 하나와 이유 한 문장이 남습니다. 프로젝트 파일이 그대로인지도 확인하세요.

실행을 요청할 때는 검토할 탭, 작업할 탭, 허용 범위를 지정하세요. `pingpong-runs/`에는 답변 전문이 저장되므로 공유 전에 내용을 확인하세요. [모드별 예시와 동작 흐름](docs/agent-pingpong.ko.md)을 참고하세요. 중계를 시작한 세션이 직접 한쪽이 되는 방식(`--a local`)은 고급·수동 모드이며, 그 세션이 다른 대화를 시작하면 멈춥니다. [한계 안내](docs/agent-pingpong.ko.md#고급-시작한-세션이-직접-참여)를 참고하세요.

### 테스트

저장소 루트에서 `bun test tests/agent-pingpong`을 실행하세요. 테스트는 모의 `hc`와 임시 폴더를 사용하며 실제 탭이 필요하지 않습니다. `bash tests/agent-pingpong/live/live-hc-check.sh`는 격리된 코어와 가짜 에이전트로 실제 `hc`에서 전달과 백그라운드 실행을 다시 확인합니다.

## 에이전트 핸드오프

기본은 계속 에이전트 핑퐁입니다. 에이전트 핸드오프는 이미 열린 두 탭을 위한 대안으로, 각 쪽이 최종 답변을 저장하고 `push` 명령 하나를 실행하면 상대 탭이 작업 중일 때 기다렸다가 라운드와 답변 파일 경로를 전달하고 끝납니다. 종료 표시는 결과를 기록한 뒤 상대 탭에 요청 대신 종료 알림을 한 번 보냅니다. 두 탭 모두 Bun과 `hc`가 필요하며, 새 탭을 만들거나 local 방식을 쓰지 않습니다. 영어판은 `agent-handoff`입니다.

```sh
npx skills@1.11.0 add Yoonwoo-Ha/agent-skills --skill agent-handoff-ko -a codex -g
```

수동으로 설치할 때는 [스킬 폴더](skills/agent-handoff-ko)(`SKILL.md`, `handoff.ts`)를 실행을 시작하는 에이전트의 `~/.agents/skills/agent-handoff-ko/`에 복사하세요. 매 메시지에 push 명령 전체 경로가 들어가므로 두 탭 모두 그 경로를 실행할 수 있어야 합니다. 실행마다 새 폴더(예: `<작업 폴더>/.handoff/<run-id>/`)를 쓰고 `.handoff/`는 버전 관리에서 제외하세요. 탭은 주소, hc 이름, Ovis 탭 이름으로 지정할 수 있으며, 없거나 여러 개인 이름은 거부합니다. 테스트: `bun test tests/agent-handoff`(모의 `hc`, 실제 탭 불필요).

## 에이전트 카운슬

세 개 이상의 탭에 같은 질문을 검토시킬 때 씁니다. 참가자는 서로의 답을 모르는 채 먼저 의견을 내고, 익명으로 비평한 뒤 최종 입장을 냅니다. 의장 탭은 합의점과 남은 이견, 권고안을 정리하며 결정은 사용자가 합니다. 참가자 3~5명과 의장까지 이미 열린 탭이 모두 4~6개 필요하고, 새 탭을 만들지 않습니다. 모든 탭에 Bun과 `hc`가 있어야 하고, 하드 링크를 지원하는 같은 파일시스템을 써야 합니다. 영어판은 `agent-council`입니다.

`submit`, `advance`, `resend`를 실행한 탭은 자기가 할 일을 메시지 대신 명령 출력으로 받습니다. 이때 자기 탭을 `submit`은 `--from`으로, `advance`와 `resend`는 `HC_TERMINAL_ID`로 알아봅니다. `init`과 `submit`은 바쁜 탭을 기다리느라 오래 걸릴 수 있으며, 중단되면 `resend`로 이어 갑니다.

```sh
npx skills@1.11.0 add Yoonwoo-Ha/agent-skills --skill agent-council-ko -a codex -g
```

수동으로 설치할 때는 [스킬 폴더](skills/agent-council-ko)(`SKILL.md`, `council.ts`)를 의장 탭의 에이전트가 쓰는 `~/.agents/skills/agent-council-ko/`에 복사하세요. 메시지에 명령 전체 경로가 들어가므로 모든 탭이 그 경로를 실행할 수 있어야 합니다. 그다음 의장을 맡을 탭에 이렇게 요청하세요.

> 에이전트 카운슬로 ‘기획’, ‘검토’, ‘조사’ 탭이 이 서비스를 나눌지 토론하게 하고, 네가 의장을 맡아 줘.

실행 폴더에는 답변 전문이 남으니 저장소 밖에 두세요. 테스트: `bun test tests/agent-council`(두 언어판 모두, 모의 `hc`, 실제 탭 불필요).

## 라이선스

[MIT](LICENSE) © 2026 Yoonwoo-Ha
