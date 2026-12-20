import { atom } from 'jotai'

export interface KnowledgeWriteDialogState {
  open: boolean
  filePath: string
  fileAccess?: File
}

export const knowledgeWriteDialogAtom = atom<KnowledgeWriteDialogState>({
  open: false,
  filePath: '',
})
