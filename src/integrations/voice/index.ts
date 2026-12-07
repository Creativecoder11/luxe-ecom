/**
 * Voice/telephony port. No provider is chosen (D-061), so nothing is implemented: always UNCONFIGURED,
 * no network call. Call attempts are logged by hand in the CRM.
 */
export interface VoiceCallRequest {
  toE164: string;
  staffUserId: string;
}

export interface VoicePort {
  readonly provider: string;
  readonly requiredEnv: readonly string[];
  state(): { state: "UNCONFIGURED"; reason: string };
  startCall(request: VoiceCallRequest): Promise<{ ok: false; reason: "UNCONFIGURED" }>;
}

const unconfiguredVoice: VoicePort = {
  provider: "none",
  requiredEnv: [],
  state: () => ({ state: "UNCONFIGURED", reason: "No voice provider is chosen. Log calls by hand in the CRM." }),
  startCall: async () => ({ ok: false, reason: "UNCONFIGURED" }),
};

export function getVoicePort(): VoicePort {
  return unconfiguredVoice;
}
