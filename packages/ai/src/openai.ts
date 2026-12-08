import OpenAI from "openai";
import { zodResponseFormat } from "openai/helpers/zod";
import { AnalysisSchema, InvalidAnalysisError, validateAnalysis, type Classifier, type ClassifyInput, type ClassifyOutput } from "./schema.js";
import { SYSTEM_PROMPT, buildUserPrompt } from "./prompt.js";

export class OpenAIClassifier implements Classifier {
  readonly name = "openai";
  private readonly client: OpenAI;

  constructor(apiKey: string, private readonly model: string) {
    this.client = new OpenAI({ apiKey, maxRetries: 2, timeout: 60_000 });
  }

  async classify(input: ClassifyInput): Promise<ClassifyOutput> {
    const completion = await this.client.beta.chat.completions.parse({
      model: this.model,
      temperature: 0,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: buildUserPrompt(input) },
      ],
      response_format: zodResponseFormat(AnalysisSchema, "reddit_feedback_analysis"),
    });
    const msg = completion.choices[0]?.message;
    if (msg?.refusal) throw new InvalidAnalysisError(`model refused: ${msg.refusal}`);
    if (!msg?.parsed) throw new InvalidAnalysisError("model returned no structured output");
    return {
      result: validateAnalysis(msg.parsed),
      model: completion.model,
      inputTokens: completion.usage?.prompt_tokens,
      outputTokens: completion.usage?.completion_tokens,
    };
  }
}
