export const IPC_CHANNELS = {
  // File & dialog operations
  SELECT_FILES: 'dialog:select-files',
  SELECT_DIRECTORY: 'dialog:select-directory',
  INSPECT_FILES: 'file:inspect',
  OPEN_PATH: 'shell:open-path',
  SHOW_ITEM_IN_FOLDER: 'shell:show-item-in-folder',

  // Inspection / metadata
  GET_PDF_INFO: 'pdf:get-info',
  GET_PDF_THUMBNAILS: 'pdf:get-thumbnails',
  GET_MEDIA_INFO: 'media:get-info',

  // Task queue
  SUBMIT_TASK: 'task:submit',
  CANCEL_TASK: 'task:cancel',
  RETRY_TASK: 'task:retry',
  CLEAR_COMPLETED_TASKS: 'task:clear-completed',
  GET_TASKS: 'task:get-all',
  TASK_UPDATE: 'task:update',

  // Settings & environment
  GET_SETTINGS: 'settings:get',
  SAVE_SETTINGS: 'settings:save',
  GET_ENV_STATUS: 'env:get-status'
} as const

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS]
