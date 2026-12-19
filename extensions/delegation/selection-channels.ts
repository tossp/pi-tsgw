import type { SimpleStreamOptions } from "@earendil-works/pi-ai";
import type { PayloadWriter } from "#tsgw/models/_tools";

export interface SelectionChannel {
	modelId: string;
	reasoning?: SimpleStreamOptions["reasoning"];
	preparePayload?: (writer: PayloadWriter) => void;
}

export const SELECTION_CHANNELS: {
	primary: SelectionChannel;
	primaryTimeoutMs: number;
	backup: SelectionChannel;
} = {
	primary: {
		modelId: "hy4-flash",
		// 宿主省略关闭思考时的 effort，混元需要显式设置。
		preparePayload: writer => writer.set("reasoning_effort", "no_think"),
	},
	primaryTimeoutMs: 7_000,
	backup: { modelId: "deepseek-flash", reasoning: "low" },
};
