# Agent Skills

[English](README.md) · [에이전트 핑퐁 사용 안내](docs/agent-pingpong.ko.md)

코딩 에이전트용 스킬 모음입니다. `skills/` 아래에서 필요한 스킬 폴더만 골라 설치할 수 있습니다.

| 스킬 | 주요 기능 | 지원 환경 |
| --- | --- | --- |
| [에이전트 핑퐁](skills/agent-pingpong-ko/SKILL.md) | 두 에이전트가 합의할 때까지 토론하거나, 한쪽이 작업하고 다른 쪽이 결과를 검토합니다. | Linux의 Ovis |

## 에이전트 핑퐁

Ovis에서 검증한 비공식 커뮤니티 스킬입니다. 두 탭의 에이전트가 같은 파일을 읽고 쓸 수 있어야 하며 파일시스템이 하드 링크를 지원해야 합니다. 중계를 시작하는 환경에서 [Bun](https://bun.sh/)과 herdr-core 명령어 `hc`를 사용할 수 있어야 합니다. 내부 메시지와 종료 표시는 한국어입니다.

### 설치

한국어판과 [영어판](README.md) 중 하나를 선택하세요. 기존에 `agent-pingpong` 이름으로 한국어판을 설치했다면 그대로 사용할 수 있습니다. 같은 이름으로 다시 설치하면 영어판으로 바뀝니다. 한국어판을 새로 설치할 때는 아래 명령을 사용하세요.

Node.js와 Git이 설치된 환경에서 다음 명령을 실행하면 Codex의 모든 프로젝트에서 이 스킬을 사용할 수 있습니다. 기존 스킬을 수정해 사용 중이라면 먼저 백업하세요.

```sh
npx skills@1.11.0 add Yoonwoo-Ha/agent-skills --skill agent-pingpong-ko -a codex -g
```

수동으로 설치할 때는 [스킬 폴더](skills/agent-pingpong-ko)를 `~/.agents/skills/agent-pingpong-ko/`에 복사하세요. `SKILL.md`와 `pingpong.ts`가 모두 필요하며, `pingpong-bg.sh`는 중계를 백그라운드로 실행합니다. 중계를 시작하는 에이전트에 설치하면 상대 탭은 중계 메시지로 지시를 받습니다.

### 사용 예시

다른 에이전트 탭의 이름이 **검토**라면 현재 세션에서 이렇게 요청하세요.

> 에이전트 핑퐁으로 ‘검토’ 탭과 배포 체크리스트에 ‘테스트 통과’만 있으면 충분한지 토론해 줘. 추가할 항목 하나에 합의하고 이유를 한 문장으로 설명해 줘. 프로젝트 파일은 수정하지 마.

합의에 성공하면 중계 결과가 `agreed`이고 `final.md`에 항목 하나와 이유 한 문장이 남습니다.

실행을 요청할 때는 작업할 탭과 허용 범위를 지정하세요. `pingpong-runs/`에는 답변 전문이 저장되므로 공유 전에 내용을 확인하세요. [모드별 예시와 동작 흐름](docs/agent-pingpong.ko.md)을 참고하세요.

검토 탭이 다른 탭에 지시하는 동안에도 검토 탭과 계속 대화하려면 `pingpong-bg.sh start`로 중계를 백그라운드에서 실행하세요. 대화 턴이 끝날 때까지 기다린 뒤 보고를 전달하며, `status`와 `stop`으로 상태를 보고 중단할 수 있습니다. [백그라운드 중계 안내](docs/agent-pingpong.ko.md#백그라운드-중계)를 참고하세요.

### 테스트

저장소 루트에서 `bun test tests/agent-pingpong`을 실행하세요. 테스트는 모의 `hc`와 임시 폴더를 사용하며 실제 탭이 필요하지 않습니다. `bash tests/agent-pingpong/live/live-hc-check.sh`는 격리된 코어와 가짜 에이전트로 실제 `hc`에서 전달과 백그라운드 실행을 다시 확인합니다.

## 라이선스

[MIT](LICENSE) © 2026 Yoonwoo-Ha
