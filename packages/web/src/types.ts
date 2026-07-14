import type {
  ChatSession, SessionStatus, Message, Part, TextPart, ReasoningPart, ToolPart, ToolState,
  DesignLibrary, SSEEvent, PageGeneratingData, PageGeneratedData,
  CanvasPage, ContextItem, AskUserQuestionItem, AskUserQuestionOption,
  MarketSkill, InstalledSkill, AppSettings, AppErrorBody, AppErrorCode,
  DesignDeviceType, EndedReason, SessionOccupancy, MessageOutcome,
  UserMessage, AssistantMessage,
} from '@design-agent/shared'

export type {
  ChatSession, SessionStatus, Message, Part, TextPart, ReasoningPart, ToolPart, ToolState,
  DesignLibrary, SSEEvent, PageGeneratingData, PageGeneratedData,
  CanvasPage, ContextItem, AskUserQuestionItem, AskUserQuestionOption,
  MarketSkill, InstalledSkill, AppSettings, AppErrorBody, AppErrorCode,
  DesignDeviceType, EndedReason, SessionOccupancy, MessageOutcome,
  UserMessage, AssistantMessage,
}

export {
  isOccupancyWorking,
  isFailureEndedReason,
  statusForEndedReason,
  messagePreviewText,
} from '@design-agent/shared'
