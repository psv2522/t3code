import type * as EffectAcpSchema from "effect-acp/compat";
import {
  buildUrlElicitationQuestion,
  parseMcpElicitationForm,
  withOptionalChoices as withOptionalChoicesCore,
  type ElicitationActionResponse,
  type ElicitationForm as CoreElicitationForm,
  type ElicitationQuestionForm as CoreElicitationQuestionForm,
} from "@t3tools/provider-core/server/mcpElicitationForm";

export type ElicitationQuestionForm = Omit<CoreElicitationQuestionForm, "respond"> & {
  readonly respond: (
    ...args: Parameters<CoreElicitationQuestionForm["respond"]>
  ) => EffectAcpSchema.CreateElicitationResponse;
};

export type ElicitationForm = Omit<CoreElicitationForm, "content"> & {
  readonly content: (
    ...args: Parameters<CoreElicitationForm["content"]>
  ) => Record<string, EffectAcpSchema.ElicitationContentValue> | undefined;
};

export { buildUrlElicitationQuestion };

export function withOptionalChoices(
  form: ElicitationQuestionForm,
  requestedSchema: unknown,
): ElicitationQuestionForm {
  return withOptionalChoicesCore(
    form as unknown as CoreElicitationQuestionForm,
    requestedSchema,
  ) as ElicitationQuestionForm;
}

export function parseElicitationForm(
  requestedSchema: unknown,
  message: string,
  options?: { readonly allowOther?: boolean },
): ElicitationForm | undefined {
  return parseMcpElicitationForm(requestedSchema, message, options) as ElicitationForm | undefined;
}

export type { ElicitationActionResponse };
