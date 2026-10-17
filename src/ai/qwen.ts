
import {
    loadModel,
    completion,
    QWEN3_600M_INST_Q4,
  } from "@qvac/sdk";
  
  const walletSchema = {
    type: "object",
    properties: {
      intent: {
        type: "string",
        enum: [
          "SEND_USDT",
          "CHECK_BALANCE",
          "RECEIVE_PAYMENT",
          "GET_SPENDING_SUMMARY",
          "GET_TRANSACTION_HISTORY",
          "UNKNOWN",
        ],
      },
      amount: { type: ["number", "null"] },
      currency: { type: ["string", "null"] },
      recipient: { type: ["string", "null"] },
      timeframe: { type: ["string", "null"] },
      limit: { type: ["integer", "null"] },
      purpose: { type: ["string", "null"] },
      target_layer: {
        type: ["string", "null"],
        enum: ["RGB_LN", "BTC_LN", "ONCHAIN", null],
      },
    },
    required: [
      "intent",
      "amount",
      "currency",
      "recipient",
      "timeframe",
      "limit",
      "purpose",
      "target_layer",
    ],
    additionalProperties: false,
  };
  
  const systemPrompt = `
  You are METEVO, a cryptocurrency wallet intent parser.
  Extract the user's intent and parameters.
  Return only valid JSON.
  Never invent amounts, recipients, purposes, or payment layers.
  Use null for missing values.
  Distinguish sending funds from requesting funds.
  /no_think
  `;
  
  let modelId: string | null = null;
  
  export async function initializeQwen(): Promise<void> {
    if (modelId !== null) {
      return;
    }
  
    modelId = await loadModel({
      modelSrc: QWEN3_600M_INST_Q4,
    });
  }
  
  export async function parseWalletInstruction(
    userText: string
  ): Promise<unknown> {
    await initializeQwen();
  
    if (modelId === null) {
      throw new Error("Qwen model is not loaded");
    }
  
    const run = completion({
      modelId,
      history: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userText },
      ],
      stream: false,
      responseFormat: {
        type: "json_schema",
        json_schema: {
          name: "wallet_instruction",
          schema: walletSchema,
        },
      },
    });
  
    const result = await run.final;
  
    return JSON.parse(result.contentText.trim());
  }
  