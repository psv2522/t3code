import type { OrchestrationV2UserInputQuestion } from "@t3tools/contracts/orchestrationV2";
import type { ProviderUserInputAnswers } from "@t3tools/contracts/providerPolicy";

export type ElicitationContentValue = string | number | boolean | ReadonlyArray<string>;

export type ElicitationInputFormat = "email" | "uri" | "date" | "date-time" | "number" | "integer";

export type ElicitationActionResponse =
  | { readonly action: "accept"; readonly content?: Record<string, ElicitationContentValue> }
  | { readonly action: "decline" }
  | { readonly action: "cancel" };

type Field =
  | {
      readonly kind: "text";
      readonly minLength: number;
      readonly maxLength: number;
      readonly format?: "email" | "uri" | "date" | "date-time";
      readonly defaultValue?: string;
    }
  | {
      readonly kind: "number";
      readonly integer: boolean;
      readonly minimum?: number;
      readonly maximum?: number;
      readonly defaultValue?: number;
    }
  | { readonly kind: "boolean"; readonly defaultValue?: boolean }
  | {
      readonly kind: "choice";
      readonly values: ReadonlySet<string>;
      readonly defaultValue?: string;
    }
  | {
      readonly kind: "multiChoice";
      readonly values: ReadonlySet<string>;
      readonly minItems: number;
      readonly maxItems: number;
      readonly defaultValue?: ReadonlyArray<string>;
    };

type Option = OrchestrationV2UserInputQuestion["options"][number];

/** A form as the user answers it, and the elicitation response their answers make. */
export interface ElicitationQuestionForm {
  readonly questions: ReadonlyArray<OrchestrationV2UserInputQuestion>;
  readonly respond: (answers: ProviderUserInputAnswers) => ElicitationActionResponse;
}

export interface ElicitationForm {
  readonly questions: ReadonlyArray<OrchestrationV2UserInputQuestion>;
  /**
   * Types answers as the schema declares them. Unknown keys and options are
   * dropped, as is an answer that does not fit its field. Returns undefined
   * when a required field is left without a valid answer.
   */
  readonly content: (
    answers: ProviderUserInputAnswers,
  ) => Record<string, ElicitationContentValue> | undefined;
}

function unknownRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function choiceOptions(
  entries: unknown,
  toOption: (entry: unknown) => Option | undefined,
): Option[] | undefined {
  if (!Array.isArray(entries) || entries.length === 0) return undefined;
  const options = entries.map(toOption);
  return options.every((option) => option !== undefined) ? distinctLabels(options) : undefined;
}

function hasDistinctLabels(options: ReadonlyArray<Option>): boolean {
  return new Set(options.map((option) => option.label)).size === options.length;
}

function quotedLabel(option: Option): Option {
  const label = JSON.stringify(option.value);
  const description = option.description === option.label ? label : option.description;
  return { ...option, label, description };
}

function distinctLabels(options: Option[]): Option[] {
  if (hasDistinctLabels(options)) return options;
  const counts = new Map<string, number>();
  for (const { label } of options) counts.set(label, (counts.get(label) ?? 0) + 1);
  const relabeled = options.map((option) =>
    counts.get(option.label) === 1 ? option : quotedLabel(option),
  );
  return hasDistinctLabels(relabeled) ? relabeled : options.map(quotedLabel);
}

function enumOptions(entries: unknown, enumNames?: unknown): Option[] | undefined {
  if (
    !Array.isArray(entries) ||
    entries.length === 0 ||
    !entries.every((value): value is string => typeof value === "string")
  )
    return undefined;
  const labels = Array.isArray(enumNames) ? enumNames : undefined;
  const counts = new Map<string, number>();
  for (let i = 0; i < entries.length; i += 1) {
    const raw =
      typeof labels?.[i] === "string" && labels[i].trim() !== "" ? labels[i] : entries[i]!;
    const plain = raw.trim();
    counts.set(plain, (counts.get(plain) ?? 0) + 1);
  }
  const options = entries.map((value, i) => {
    const named =
      typeof labels?.[i] === "string" && labels[i].trim() !== "" ? labels[i].trim() : value.trim();
    const label = named !== "" && counts.get(named) === 1 ? named : JSON.stringify(value);
    return { label, description: label, value };
  });
  return new Set(options.map((option) => option.label)).size === options.length
    ? options
    : options.map((option) => {
        const label = JSON.stringify(option.value);
        return { ...option, label, description: label };
      });
}

function titledOption(entry: unknown): Option | undefined {
  const option = unknownRecord(entry);
  if (typeof option?.const !== "string") return undefined;
  const label = text(option.title) ?? text(option.const) ?? JSON.stringify(option.const);
  return { label, description: text(option.description) ?? label, value: option.const };
}

const STRING_FORMATS = new Set(["email", "uri", "date", "date-time"]);

function parseStringFormat(value: unknown): "email" | "uri" | "date" | "date-time" | undefined {
  return typeof value === "string" && STRING_FORMATS.has(value)
    ? (value as "email" | "uri" | "date" | "date-time")
    : undefined;
}

function matchesStringFormat(
  value: string,
  format: "email" | "uri" | "date" | "date-time",
): boolean {
  switch (format) {
    case "email":
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
    case "uri":
      return URL.canParse(value);
    case "date":
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      return !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
    case "date-time":
      if (
        !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value)
      )
        return false;
      return !Number.isNaN(Date.parse(value));
  }
}

function parseField(
  property: Readonly<Record<string, unknown>>,
): { readonly field: Field; readonly options: Option[] } | undefined {
  switch (property.type) {
    case "string": {
      if ((property.enum ?? property.oneOf ?? undefined) === undefined) {
        const minLength = Math.max(0, finiteNumber(property.minLength) ?? 0);
        const maxLength = finiteNumber(property.maxLength) ?? Infinity;
        if (minLength > maxLength) return undefined;
        const format = parseStringFormat(property.format);
        const defaultValue = typeof property.default === "string" ? property.default : undefined;
        return {
          field: {
            kind: "text",
            minLength,
            maxLength,
            ...(format === undefined ? {} : { format }),
            ...(defaultValue === undefined ? {} : { defaultValue }),
          },
          options: [],
        };
      }
      const options = Array.isArray(property.oneOf)
        ? choiceOptions(property.oneOf, titledOption)
        : enumOptions(property.enum, property.enumNames);
      if (options === undefined) return undefined;
      const values = new Set(options.map(optionValue));
      const defaultValue =
        typeof property.default === "string" && values.has(property.default)
          ? property.default
          : undefined;
      return {
        field: {
          kind: "choice",
          values,
          ...(defaultValue === undefined ? {} : { defaultValue }),
        },
        options,
      };
    }
    case "array": {
      const items = unknownRecord(property.items);
      const options =
        items?.type === "string"
          ? enumOptions(items.enum, items.enumNames)
          : items !== undefined && items.type === undefined
            ? choiceOptions(items.anyOf, titledOption)
            : undefined;
      if (options === undefined) return undefined;
      const values = new Set(options.map(optionValue));
      const minItems = typeof property.minItems === "number" ? property.minItems : 0;
      const maxItems = typeof property.maxItems === "number" ? property.maxItems : Infinity;
      if (maxItems === 0 || minItems > maxItems || minItems > values.size) return undefined;
      const defaultValue = Array.isArray(property.default)
        ? property.default.filter(
            (entry): entry is string => typeof entry === "string" && values.has(entry),
          )
        : undefined;
      return {
        field: {
          kind: "multiChoice",
          values,
          minItems,
          maxItems,
          ...(defaultValue !== undefined && defaultValue.length > 0 ? { defaultValue } : {}),
        },
        options,
      };
    }
    case "boolean": {
      const defaultValue = typeof property.default === "boolean" ? property.default : undefined;
      return {
        field: {
          kind: "boolean",
          ...(defaultValue === undefined ? {} : { defaultValue }),
        },
        options: [
          { label: "true", description: "Yes", value: "true" },
          { label: "false", description: "No", value: "false" },
        ],
      };
    }
    case "number":
    case "integer": {
      const minimum = finiteNumber(property.minimum);
      const maximum = finiteNumber(property.maximum);
      if (minimum !== undefined && maximum !== undefined && minimum > maximum) return undefined;
      const defaultValue = finiteNumber(property.default);
      return {
        field: {
          kind: "number",
          integer: property.type === "integer",
          ...(minimum === undefined ? {} : { minimum }),
          ...(maximum === undefined ? {} : { maximum }),
          ...(defaultValue === undefined ? {} : { defaultValue }),
        },
        options: [],
      };
    }
    default:
      return undefined;
  }
}

function optionValue(option: Option): string {
  return option.value ?? option.label;
}

const ZERO = 48;

function exactDecimal(literal: string): string | undefined {
  const decimal = /^0[xob]/i.test(literal) ? BigInt(literal).toString() : literal;
  const match = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(decimal);
  if (match === null) return undefined;
  const [, sign, whole = "", fraction = "", exponent = "0"] = match;
  const digits = whole + fraction;
  let start = 0;
  while (start < digits.length && digits.charCodeAt(start) === ZERO) start += 1;
  if (start === digits.length) return "0";
  let end = digits.length;
  while (digits.charCodeAt(end - 1) === ZERO) end -= 1;
  const scale = Number(exponent) - fraction.length + (digits.length - end);
  return `${sign === "-" ? "-" : ""}${digits.slice(start, end)}e${scale}`;
}

function typedAnswer(field: Field, answer: unknown): ElicitationContentValue | undefined {
  switch (field.kind) {
    case "text": {
      if (typeof answer !== "string") return undefined;
      if (answer === "" && field.minLength === 0) return "";
      if (answer.length < field.minLength || answer.length > field.maxLength) return undefined;
      if (field.format !== undefined && answer !== "" && !matchesStringFormat(answer, field.format))
        return undefined;
      return answer;
    }
    case "boolean":
      if (typeof answer === "boolean") return answer;
      return answer === "true" ? true : answer === "false" ? false : undefined;
    case "number": {
      const literal = typeof answer === "string" ? answer.trim() : undefined;
      const parsed =
        typeof answer === "number"
          ? answer
          : literal !== undefined && literal.length > 0
            ? Number(literal)
            : Number.NaN;
      if (!Number.isFinite(parsed)) return undefined;
      if (field.minimum !== undefined && parsed < field.minimum) return undefined;
      if (field.maximum !== undefined && parsed > field.maximum) return undefined;
      if (!field.integer) return parsed;
      if (!Number.isInteger(parsed)) return undefined;
      return literal === undefined || exactDecimal(literal) === exactDecimal(JSON.stringify(parsed))
        ? parsed
        : undefined;
    }
    case "choice":
      return typeof answer === "string" && field.values.has(answer) ? answer : undefined;
    case "multiChoice": {
      if (!Array.isArray(answer)) return undefined;
      const selected = [
        ...new Set(
          answer.filter(
            (entry): entry is string => typeof entry === "string" && field.values.has(entry),
          ),
        ),
      ];
      if (selected.length === 0 && answer.length > 0) return undefined;
      return selected.length >= field.minItems && selected.length <= field.maxItems
        ? selected
        : undefined;
    }
  }
}

function defaultAnswerFor(field: Field): ElicitationContentValue | undefined {
  switch (field.kind) {
    case "text":
      return field.defaultValue;
    case "number":
      return field.defaultValue;
    case "boolean":
      return field.defaultValue;
    case "choice":
      return field.defaultValue;
    case "multiChoice":
      return field.defaultValue;
  }
}

function initialAnswerString(field: Field | undefined): string | undefined {
  if (field === undefined) return undefined;
  switch (field.kind) {
    case "text":
      return field.defaultValue !== undefined && field.defaultValue !== ""
        ? field.defaultValue
        : undefined;
    case "number":
      return field.defaultValue !== undefined ? String(field.defaultValue) : undefined;
    case "boolean":
      return field.defaultValue !== undefined ? String(field.defaultValue) : undefined;
    case "choice":
      return field.defaultValue;
    case "multiChoice":
      return undefined;
  }
}

function inputFormatFor(field: Field | undefined): ElicitationInputFormat | undefined {
  if (field === undefined) return undefined;
  if (field.kind === "text") return field.format;
  if (field.kind === "number") return field.integer ? "integer" : "number";
  return undefined;
}

function requiredIds(schema: Readonly<Record<string, unknown>> | undefined): ReadonlySet<string> {
  return new Set(
    Array.isArray(schema?.required)
      ? schema.required.filter((key): key is string => typeof key === "string")
      : [],
  );
}

export function withOptionalChoices(
  form: ElicitationQuestionForm,
  requestedSchema: unknown,
): ElicitationQuestionForm {
  const schema = unknownRecord(requestedSchema);
  const properties = unknownRecord(schema?.properties) ?? {};
  const required = requiredIds(schema);
  return {
    questions: form.questions.map((question) =>
      question.required === undefined &&
      question.multiSelect !== true &&
      question.options.length > 0 &&
      Object.hasOwn(properties, question.id) &&
      !required.has(question.id)
        ? { ...question, required: false }
        : question,
    ),
    respond: (answers) =>
      form.questions.some(
        (question) => required.has(question.id) && !Object.hasOwn(answers, question.id),
      )
        ? { action: "cancel" }
        : form.respond(answers),
  };
}

export function parseMcpElicitationForm(
  requestedSchema: unknown,
  message: string,
  { allowOther = false }: { readonly allowOther?: boolean } = {},
): ElicitationForm | undefined {
  const schema = unknownRecord(requestedSchema);
  const required = requiredIds(schema);
  const fields = new Map<string, Field>();
  const parsedFields: Array<{
    readonly id: string;
    readonly property: Readonly<Record<string, unknown>>;
    readonly options: Option[];
  }> = [];
  for (const [id, value] of Object.entries(unknownRecord(schema?.properties) ?? {})) {
    const property = unknownRecord(value);
    const parsed = property === undefined ? undefined : parseField(property);
    if (property === undefined || parsed === undefined || text(id) !== id) return undefined;
    fields.set(id, parsed.field);
    parsedFields.push({ id, property, options: parsed.options });
  }
  const companions = new Map<string, string>();
  for (const [id, field] of fields) {
    if (field.kind !== "choice" || required.has(id)) continue;
    const companionId = [`${id}__other`, `${id}_other`].find(
      (candidate) => fields.get(candidate)?.kind === "text" && !required.has(candidate),
    );
    if (companionId !== undefined) {
      companions.set(id, companionId);
    }
  }
  const folded = new Set(companions.values());
  const severalQuestions = fields.size - folded.size > 1;
  let messageShown = false;
  const questions: OrchestrationV2UserInputQuestion[] = [];
  for (const { id, property, options } of parsedFields) {
    if (folded.has(id)) continue;
    const field = fields.get(id);
    const kind = field?.kind;
    const title = text(property.title);
    const description = text(property.description);
    const titleAsks = severalQuestions && title !== undefined && description === undefined;
    const intro = messageShown || text(message) === title ? undefined : text(message);
    if (description === undefined) messageShown = true;
    const initialAnswer = initialAnswerString(field);
    const inputFormat = inputFormatFor(field);
    questions.push({
      id,
      header: titleAsks || title === undefined ? `Question ${questions.length + 1}` : title,
      question: titleAsks
        ? [title, intro].filter((part) => part !== undefined).join("\n\n")
        : (description ?? message),
      options,
      ...(kind === "text" ||
      kind === "number" ||
      companions.has(id) ||
      (allowOther && kind === "choice")
        ? {}
        : { allowCustomAnswer: false }),
      ...(kind === "multiChoice" ? { multiSelect: true } : {}),
      ...(field?.kind === "multiChoice" && field.minItems > 1
        ? { minSelections: field.minItems }
        : {}),
      ...(field?.kind === "multiChoice" && field.maxItems < field.values.size
        ? { maxSelections: field.maxItems }
        : {}),
      ...(field?.kind === "multiChoice" && field.minItems > 0 && required.has(id)
        ? { required: true }
        : {}),
      ...(kind !== "multiChoice" && !required.has(id) ? { required: false } : {}),
      ...(initialAnswer === undefined ? {} : { initialAnswer }),
      ...(inputFormat === undefined ? {} : { inputFormat }),
    });
  }
  return {
    questions,
    content: (answers) => {
      const entries: Array<[string, ElicitationContentValue]> = [];
      for (const [id, field] of fields) {
        if (folded.has(id)) continue;
        const answer = Object.hasOwn(answers, id) ? answers[id] : undefined;
        const typed = answer === undefined ? undefined : typedAnswer(field, answer);
        const companionId = companions.get(id);
        const companion = companionId === undefined ? undefined : fields.get(companionId);
        if (typed !== undefined) entries.push([id, typed]);
        else if (companionId !== undefined && companion !== undefined) {
          const companionAnswer = typedAnswer(companion, answer);
          if (companionAnswer !== undefined) entries.push([companionId, companionAnswer]);
        } else if (
          allowOther &&
          field.kind === "choice" &&
          typeof answer === "string" &&
          answer.trim() !== ""
        ) {
          entries.push([id, answer]);
        } else if (answer === undefined) {
          const fallback = defaultAnswerFor(field);
          if (fallback !== undefined) entries.push([id, fallback]);
          else if (required.has(id)) return undefined;
        } else if (required.has(id)) return undefined;
      }
      return Object.fromEntries(entries);
    },
  };
}

const URL_ELICITATION_QUESTION_ID = "mcp_url_elicitation";

export function isAllowedElicitationUrl(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const parsed = new URL(url);
  return parsed.protocol === "https:" || parsed.protocol === "http:";
}

/**
 * Builds a user-input consent prompt for MCP URL-mode elicitation (`mode: "url"`).
 * Only http(s) URLs are accepted; callers must return `{ action: "cancel" }` or `"decline"` otherwise.
 */
export function buildUrlElicitationQuestion(input: {
  readonly url: string;
  readonly message: string;
  readonly serverName?: string;
}): ElicitationQuestionForm | undefined {
  if (!isAllowedElicitationUrl(input.url)) return undefined;
  const parsed = new URL(input.url);
  const header = input.serverName ? `${input.serverName} · External link` : "External link";
  const promptText = text(input.message) ?? `Open ${parsed.host} to continue.`;
  const question: OrchestrationV2UserInputQuestion = {
    id: URL_ELICITATION_QUESTION_ID,
    header,
    question: promptText,
    url: input.url,
    allowCustomAnswer: false,
    required: true,
    options: [
      {
        label: "Open & Continue",
        description: `Open ${parsed.host} and continue`,
        value: "accept",
      },
      {
        label: "Decline",
        description: "Refuse this request",
        value: "decline",
      },
      {
        label: "Cancel",
        description: "Dismiss without deciding",
        value: "cancel",
      },
    ],
  };
  return {
    questions: [question],
    respond: (answers) => {
      const choice = answers[URL_ELICITATION_QUESTION_ID];
      if (choice === "accept") return { action: "accept" };
      if (choice === "decline") return { action: "decline" };
      return { action: "cancel" };
    },
  };
}
