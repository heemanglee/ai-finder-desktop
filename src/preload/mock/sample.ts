import type { SidebarPlace } from '../../shared/files';
import { MockTree } from './tree';

// The sample folders and files of docs/prototypes/finder/finder.js (`add(...)`), with the same
// names, sizes, dates, and text, so the renderer shows what the prototype's reference images show.

const KB = 1024;

/** Noon in Korea, so the date reads the same in any time zone a test runs in. */
const day = (date: string) => `${date}T03:00:00.000Z`;

/**
 * The MVP spec's text. A function rather than a top-level constant: the bundler keeps a top-level
 * `[...].join()` call in case it has side effects, which would leave this text in a build without
 * the mock (scripts/check-no-mock-in-build.mjs checks this).
 */
function specBody(): string {
  return [
    '# AI Finder 프로젝트 목표와 MVP',
    '## 프로젝트 목표',
    '파일명이나 저장 위치를 잊어도 기억나는 내용을 한국어로 설명해 원본 문서를 찾을 수 있는 로컬 우선 파일 브라우저를 만든다. macOS와 Windows에서 macOS Finder에 익숙한 탐색 방식을 제공한다. 파일 탐색과 관리는 OS가 접근을 허용한 경로에서 제공하고, 문서 본문은 사용자가 검색 대상으로 등록한 폴더 안에서 로컬로 처리한다.',
    '## MVP 1 · Finder 탐색과 수동 증분 인덱싱',
    '사용자가 앱을 열면 즐겨찾는 위치와 폴더를 탐색하는 왼쪽 사이드바, 경로 이동 도구, 중앙 파일 목록이 보인다. 기본 탐색 범위에는 목록 정렬, 기본 앱으로 열기, 복사·이동·휴지통으로 보내기·이름 변경·폴더 생성이 포함된다. 모델 설치 전에도 파일 브라우저를 사용할 수 있다.',
    '각 폴더 목록 상단에는 현재 폴더와 모든 하위 폴더의 파일 및 폴더를 함께 설명하는 읽기 전용 요약 바를 표시한다. 파일·폴더 개수는 표시하지 않는다.',
    '본문을 검색할 인덱스가 없으면 패널에서 폴더 등록으로 안내한다. 사용자가 검색 폴더를 지정하고 최초 인덱싱을 실행하면 하위 폴더까지 재귀 탐색한다. 본문 검색 대상은 TXT, Markdown, 텍스트를 추출할 수 있는 PDF로 한정한다.',
    '파일을 바꾼 뒤 사용자가 인덱스 갱신 버튼을 누르면 등록 범위를 다시 확인한다. 추가·수정된 지원 문서만 본문 추출과 임베딩을 수행하고, 삭제가 확인된 파일은 검색 결과에서 제거한다.',
    '## MVP 2 · 자동 증분 인덱싱',
    '사용자가 등록한 폴더의 생성·수정·이동·삭제 이벤트를 감지해 MVP 1의 증분 갱신을 자동 실행한다. 연속 저장으로 발생한 중복 이벤트를 합치고 앱 종료 중 생긴 변경은 다음 실행 때 확인한다.',
    '## MVP 3 이후 방향',
    '사용자가 허용한 범위에서 자동 인덱싱 대상을 넓히고, 대량 문서 처리 시 메모리·배터리 사용량과 검색 품질을 개선한다. OCR, 추가 문서 형식, 생성형 요약의 우선순위는 첫 두 버전의 사용 결과를 바탕으로 결정한다.',
  ].join('\n\n');
}

/**
 * Small PNG thumbnails for the image and the PDF in 여행, which no reference image
 * previews, so quick look and the gallery can show a picture (AIF-23). A function
 * for the same reason as `specBody`.
 */
function sampleThumbnails(): { photo: string; receipt: string } {
  return {
    // A 64 × 48 seaside peak: sky, a green hill, and the sea.
    photo:
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAIAAAAuKetIAAABF0lEQVR42u3PS0pDURCE4VqRK3DscrIcEREREZEgIiIiIlFjiFFjiIoPfOBjBbUEBz25qDG55/SJFDR84+6/MN+iNCwcURoWTygNS21Kw/IppWGlQ2lY7VIa1s4oDes9SsPGOaWheUlp2OxTGrauKA3bA0rDzpDSsHtNadi74RTMNWarHC9j/5alfas3XsdxcMeifq03LvdxeM9y/qg3+S/QemAhY+tN5hccP7KECetNziO0n+iuVr1J/oXOM30l1Ju0d+i+0FFyvUn4iN4rvWTWm7pPcfFGFy71ptZf9N+ZyTG9asLvGHwwWaH0qrENGH6yril0/zQqBv9S4ygGxIAYEANiQAzQHjDTaEqLATEgBsSAGJDlC9/ckVGPrwdgAAAAAElFTkSuQmCC',
    // A 36 × 48 receipt page: a blue header band and gray lines.
    receipt:
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACQAAAAwCAIAAAD2JU9CAAAAXUlEQVR42mO4Q0fAMACW/acxGGmW2eSdoCIatWzYWTaaz0Ytw2vZNNIBXS0jxh2jCWRwJRDy44yuqXE0gYyIBDJagoxWMaMJZLQEGa1iRhPIaBUzmkDIzdTDcFQOAMDReGOYWl2TAAAAAElFTkSuQmCC',
  };
}

export interface Sample {
  tree: MockTree;
  /** Sidebar places by node id, so a renamed folder keeps its place. */
  places: { section: SidebarPlace['section']; role: SidebarPlace['role']; id: number }[];
  /** `ai-finder`, which the prototype starts in and has already included in the search scope. */
  includedId: number;
  /** `ai-finder` as well: the prototype's first screen (`current = project`), kept for `01-browse.png`. */
  startId: number;
  homeId: number;
  trashId: number;
}

export function createSample(): Sample {
  const tree = new MockTree();
  const file = (parent: number, name: string, kb: number, date: string, body = '') =>
    tree.addFile(parent, name, kb * KB, day(date), body);
  const folder = (parent: number | null, name: string, date?: string) =>
    tree.addFolder(parent, name, date === undefined ? undefined : day(date)).id;

  const home = folder(null, '홈');
  const project = folder(home, 'ai-finder');
  file(
    project,
    'README.md',
    2,
    '2026-12-06',
    'AI Finder is a local file browser designed to help you find documents by describing what you remember, even if you have forgotten the filename or where you saved it. It targets macOS on ARM64 and Windows on x64. The MVP specification is under review, and the repository currently contains the project documentation.',
  );
  const agents = file(
    project,
    'AGENTS.md',
    1,
    '2026-12-06',
    '이 파일이 있는 디렉토리를 프로젝트 작업 루트로 사용한다. 아래 경로는 모두 이 파일을 기준으로 한다.',
  );
  // Locked by another program: already in the search scope, and skipped as temporarily unavailable when refreshed.
  agents.locked = true;
  file(project, 'CLAUDE.md', 1, '2026-12-06', '@AGENTS.md');
  const desktop = folder(project, 'desktop');
  file(
    desktop,
    'README.md',
    2,
    '2026-12-06',
    'This directory contains the project layout for the macOS and Windows app. The planned stack is Electron and TypeScript with a React interface. The interface, local file services, and indexing worker will ship together as one desktop application.',
  );
  folder(desktop, 'tests');
  const src = folder(desktop, 'src');
  for (const name of ['main', 'preload', 'renderer', 'shared']) folder(src, name);
  folder(folder(src, 'workers'), 'indexing');
  const docs = folder(project, 'docs');
  const specs = folder(folder(docs, 'superpowers'), 'specs');
  file(specs, '2026-12-06-ai-finder-mvp-design.md', 9, '2026-12-06', specBody());
  const finder = folder(folder(docs, 'prototypes'), 'finder');
  file(finder, 'index.html', 3, '2026-12-06');
  file(finder, 'finder.css', 19, '2026-12-06');
  file(finder, 'finder.js', 34, '2026-12-06');
  file(finder, 'preview-search.png', 114, '2026-12-06');

  // Not in the search scope yet: the prototype includes it to show progress and a scanned PDF.
  const travel = folder(home, '여행', '2026-11-28');
  file(
    travel,
    '제주 숙소 예약 확인서.pdf',
    84,
    '2026-11-28',
    '제주 애월 바다숙소 예약 확인서. 체크인은 오후 3시, 체크아웃은 오전 11시입니다. 도착 30분 전에 프런트로 연락해 주세요.',
  );
  // A scanned PDF: there is no text to extract.
  file(travel, '항공권 영수증.pdf', 312, '2026-11-28').thumbnail = sampleThumbnails().receipt;
  file(
    travel,
    '여행 준비물.txt',
    1,
    '2026-11-28',
    '제주 여행 준비물: 선크림, 우산, 보조 배터리, 신분증.',
  );
  file(travel, '숙소 주변 맛집.md', 1, '2026-11-28', '애월 해안도로 근처 고기국수 집과 카페 목록.');
  const photos = folder(travel, '사진', '2026-11-28');
  file(photos, '성산일출봉.png', 2048, '2026-11-28').thumbnail = sampleThumbnails().photo;
  // For the large folder confirmation: 2,399 documents only counted, plus 보관함 안내.md, make 2,400.
  const archive = tree.addFolder(home, '자료 보관함', day('2026-11-20'));
  archive.bulk = 2399;
  file(
    archive.id,
    '보관함 안내.md',
    1,
    '2026-11-20',
    '부서별 회의록과 보고서를 연도별로 모아 둔 보관함이다.',
  );
  // Not text behind a text extension (Shift_JIS bytes), for readText's not-text. No reference
  // image lists this folder, and .html is not a searched document, so it adds no document to the
  // large folder confirmation.
  file(archive.id, '회의록 서식.html', 3, '2026-11-20').notText = true;
  const trash = folder(null, '휴지통');

  return {
    tree,
    places: [
      { section: 'favorites', role: 'folder', id: project },
      { section: 'favorites', role: 'folder', id: docs },
      { section: 'favorites', role: 'folder', id: desktop },
      { section: 'locations', role: 'home', id: home },
      { section: 'locations', role: 'trash', id: trash },
    ],
    includedId: project,
    startId: project,
    homeId: home,
    trashId: trash,
  };
}
