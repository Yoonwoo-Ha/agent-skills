# Agent Skills

[English](README.md) · [에이전트 핑퐁 사용 안내](docs/agent-pingpong.md)

코딩 에이전트용 스킬 모음입니다. `skills/` 아래에서 필요한 스킬 폴더만 골라 설치할 수 있습니다.

| 스킬 | 주요 기능 | 지원 환경 |
| --- | --- | --- |
| [에이전트 핑퐁](skills/agent-pingpong/SKILL.md) | 두 에이전트가 합의할 때까지 토론하거나, 한쪽이 작업하고 다른 쪽이 결과를 검토합니다. | Linux의 Ovis |

## 에이전트 핑퐁

Ovis에서 검증한 비공식 커뮤니티 스킬입니다. 두 탭의 에이전트가 같은 파일을 읽고 쓸 수 있어야 하며 파일시스템이 하드 링크를 지원해야 합니다. 중계를 시작하는 환경에서 [Bun](https://bun.sh/)과 herdr-core 명령어 `hc`를 사용할 수 있어야 합니다. 내부 메시지와 종료 표시는 한국어입니다.

### 설치

Node.js와 Git이 설치된 환경에서 다음 명령을 실행하면 Codex의 모든 프로젝트에서 이 스킬을 사용할 수 있습니다. 기존 스킬을 수정해 사용 중이라면 먼저 백업하세요.

```sh
npx skills@1.11.0 add Yoonwoo-Ha/agent-skills --skill agent-pingpong -a codex -g
```

수동으로 설치할 때는 [스킬 폴더](skills/agent-pingpong)를 `~/.agents/skills/agent-pingpong/`에 복사하세요. `SKILL.md`와 `pingpong.ts`가 모두 필요합니다. 중계를 시작하는 에이전트에 설치하면 상대 탭은 중계 메시지로 지시를 받습니다.

### 사용 예시

다른 에이전트 탭의 이름이 **검토**라면 현재 세션에서 이렇게 요청하세요.

> 에이전트 핑퐁으로 ‘검토’ 탭과 배포 체크리스트에 복구 절차가 충분한지 토론해 줘. 합의한 권고안만 알려 주고 프로젝트는 수정하지 마.

실행을 요청할 때는 작업할 탭과 허용 범위를 지정하세요. `pingpong-runs/`에는 답변 전문이 저장되므로 공유 전에 내용을 확인하세요. [모드별 예시와 동작 흐름](docs/agent-pingpong.md)을 참고하세요.

### 테스트

저장소 루트에서 `bun test tests/agent-pingpong`을 실행하세요. 테스트는 모의 `hc`와 임시 폴더를 사용하며 실제 탭이 필요하지 않습니다.

## 라이선스

[MIT](LICENSE) © 2026 Yoonwoo-Ha
