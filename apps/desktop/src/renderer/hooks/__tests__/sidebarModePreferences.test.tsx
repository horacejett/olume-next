// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';

import { loadTaskInfoFields, TASK_INFO_KEY } from '@/features/cc-agent/hooks/helpers/sidebarFilterCore';
import { useTaskInfoFields } from '@/features/cc-agent/hooks/useTaskInfoFields';
import { useTaskListMode } from '../useTaskListMode';

it('restores the ordered fields of each sidebar mode across edits and reloads', () => {
  localStorage.setItem(TASK_INFO_KEY, '["cost","time"]');
  const menu = renderHook(() => ({
    list: useTaskListMode(), info: useTaskInfoFields(),
  }));
  const row = renderHook(() => ({ info: useTaskInfoFields() }));
  const inboxRow = renderHook(() => ({
    info: useTaskInfoFields('inbox'),
  }));
  const shown = () => row.result.current.info.fields;
  expect(shown()).toEqual(['cost', 'time']);
  expect(inboxRow.result.current.info.fields).toEqual(['time']);

  act(() => menu.result.current.list.setMode('inbox'));
  expect(shown()).toEqual(['time']);
  act(() => {
    menu.result.current.info.toggleField('time');
    menu.result.current.info.toggleField('pr');
  });
  act(() => menu.result.current.list.setMode('tasks'));
  expect(shown()).toEqual(['cost', 'time']);
  expect(inboxRow.result.current.info.fields).toEqual(['pr']);
  act(() => {
    menu.result.current.info.toggleField('worktree');
    menu.result.current.info.toggleField('cost');
    menu.result.current.info.toggleField('time');
  });
  act(() => menu.result.current.list.setMode('inbox'));
  expect(shown()).toEqual(['pr']);
  menu.unmount();
  row.unmount();
  inboxRow.unmount();

  expect(loadTaskInfoFields('tasks')).toEqual(['worktree']);
  expect(loadTaskInfoFields('inbox')).toEqual(['pr']);
});
