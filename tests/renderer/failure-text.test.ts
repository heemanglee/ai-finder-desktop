import { describe, expect, it } from 'vitest';
import {
  dialogFailure,
  noticeFailure,
  searchScopeFailure,
  type DialogOperation,
  type NoticeOperation,
} from '../../src/renderer/menu/failure-text';
import type { ApiErrorCode } from '../../src/shared/result';

// The failure table of the MVP spec "파일 작업 화면: 복사·이동 대상 폴더와 실패 문구" (AIF-20).

const ACCESS = '이 위치에서 작업할 수 있는 권한이 없어요.';
const LATER = '지금은 이 작업을 할 수 없어요. 잠시 뒤 다시 시도해 주세요.';
const NAME = '중복되지 않는 유효한 이름을 입력하세요.';
const GONE = '항목이나 대상 폴더를 찾을 수 없어요. 옮겨졌거나 삭제됐을 수 있어요.';

describe('dialogFailure', () => {
  const field = (text: string) => ({ kind: 'field', text });
  const table: [DialogOperation, ApiErrorCode, unknown][] = [
    ['rename', 'already-exists', field(NAME)],
    ['rename', 'invalid-name', field(NAME)],
    ['rename', 'not-found', { kind: 'refresh' }],
    ['rename', 'access-denied', field(ACCESS)],
    ['rename', 'temporarily-unavailable', field(LATER)],
    ['rename', 'internal', field('이름을 바꾸지 못했어요.')],
    ['rename', 'invalid-input', field('이름을 바꾸지 못했어요.')],
    ['newFolder', 'already-exists', field(NAME)],
    ['newFolder', 'invalid-name', field(NAME)],
    ['newFolder', 'not-found', { kind: 'refresh' }],
    ['newFolder', 'access-denied', field(ACCESS)],
    ['newFolder', 'temporarily-unavailable', field(LATER)],
    ['newFolder', 'internal', field('폴더를 만들지 못했어요.')],
    ['newFolder', 'invalid-input', field('폴더를 만들지 못했어요.')],
    ['copy', 'not-found', { kind: 'notice', text: GONE }],
    ['copy', 'access-denied', field(ACCESS)],
    ['copy', 'temporarily-unavailable', field(LATER)],
    ['copy', 'internal', field('복사하지 못했어요.')],
    ['copy', 'invalid-input', field('복사하지 못했어요.')],
    ['move', 'already-exists', field('같은 이름의 항목이 있습니다.')],
    ['move', 'not-found', { kind: 'notice', text: GONE }],
    ['move', 'access-denied', field(ACCESS)],
    ['move', 'temporarily-unavailable', field(LATER)],
    ['move', 'internal', field('이동하지 못했어요.')],
    ['move', 'invalid-input', field('이동하지 못했어요.')],
  ];

  it.each(table)('%s with %s', (operation, code, expected) => {
    expect(dialogFailure(operation, code)).toEqual(expected);
  });

  it.each<DialogOperation>(['rename', 'newFolder', 'copy', 'move'])(
    'shows nothing for cancelled on %s',
    (operation) => {
      expect(dialogFailure(operation, 'cancelled')).toEqual(field(''));
    },
  );
});

describe('noticeFailure', () => {
  const table: [NoticeOperation, ApiErrorCode, unknown][] = [
    ['trash', 'not-found', { text: null, refresh: true }],
    [
      'trash',
      'access-denied',
      { text: '휴지통으로 이동할 수 있는 권한이 없어요.', refresh: false },
    ],
    [
      'trash',
      'temporarily-unavailable',
      { text: '지금은 휴지통으로 이동할 수 없어요.', refresh: false },
    ],
    ['trash', 'internal', { text: '휴지통으로 이동하지 못했어요.', refresh: false }],
    ['trash', 'invalid-input', { text: '휴지통으로 이동하지 못했어요.', refresh: false }],
    [
      'openWithDefaultApp',
      'not-found',
      { text: '파일을 찾을 수 없어요. 옮겨졌거나 삭제됐을 수 있어요.', refresh: true },
    ],
    [
      'openWithDefaultApp',
      'access-denied',
      { text: '이 파일을 열 수 있는 권한이 없어요.', refresh: false },
    ],
    [
      'openWithDefaultApp',
      'temporarily-unavailable',
      { text: '지금은 이 파일을 열 수 없어요.', refresh: false },
    ],
    ['openWithDefaultApp', 'internal', { text: '파일을 열지 못했어요.', refresh: false }],
    ['openWithDefaultApp', 'invalid-input', { text: '파일을 열지 못했어요.', refresh: false }],
  ];

  it.each(table)('%s with %s', (operation, code, expected) => {
    expect(noticeFailure(operation, code)).toEqual(expected);
  });

  it.each<NoticeOperation>(['trash', 'openWithDefaultApp'])(
    'shows nothing for cancelled on %s',
    (operation) => {
      expect(noticeFailure(operation, 'cancelled')).toEqual({ text: null, refresh: false });
    },
  );
});

// The call failure table of the MVP spec "검색 대상 반영 화면: 호출 실패와 실패한 작업" (AIF-35).
describe('searchScopeFailure', () => {
  const none = { text: null, refresh: false };
  const say = (text: string, refresh = false) => ({ text, refresh });
  const table: ['include' | 'refresh' | 'exclude', ApiErrorCode, unknown][] = [
    ['include', 'not-found', say('항목을 찾을 수 없어요. 옮겨졌거나 삭제됐을 수 있어요.', true)],
    ['include', 'access-denied', say('이 항목을 열 수 있는 권한이 없어요.')],
    [
      'include',
      'temporarily-unavailable',
      say('지금은 이 항목을 검색 대상에 포함할 수 없어요. 잠시 뒤 다시 시도해 주세요.'),
    ],
    ['include', 'internal', say('검색 대상에 포함하지 못했어요.')],
    ['include', 'invalid-input', say('검색 대상에 포함하지 못했어요.')],
    ['include', 'cancelled', none],
    ['refresh', 'internal', say('검색 대상을 새로 고치지 못했어요.')],
    ['refresh', 'invalid-input', say('검색 대상을 새로 고치지 못했어요.')],
    ['refresh', 'cancelled', none],
    ['exclude', 'internal', say('검색 대상에서 제거하지 못했어요.')],
    ['exclude', 'invalid-input', say('검색 대상에서 제거하지 못했어요.')],
    ['exclude', 'cancelled', none],
    // Codes the table does not list for a call get its internal text.
    ['refresh', 'not-found', say('검색 대상을 새로 고치지 못했어요.')],
    ['exclude', 'access-denied', say('검색 대상에서 제거하지 못했어요.')],
    ['include', 'model-not-installed', say('검색 대상에 포함하지 못했어요.')],
  ];

  it.each(table)('%s fails with %s', (call, code, expected) => {
    expect(searchScopeFailure(call, code)).toEqual(expected);
  });
});
