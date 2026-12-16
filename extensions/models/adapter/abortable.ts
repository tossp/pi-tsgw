// race 会观察迟到的拒绝；即使自定义 fetch 或钩子不响应 signal，也及时结束等待。
export async function abortable<T>(signal: AbortSignal, action: () => T | PromiseLike<T>): Promise<T> {
	signal.throwIfAborted();
	let listener: () => void = () => {};
	const cancelled = new Promise<never>((_, reject) => {
		listener = () => reject(signal.reason);
		signal.addEventListener("abort", listener, { once: true });
	});
	try {
		return await Promise.race([Promise.resolve().then(() => {
			signal.throwIfAborted();
			return action();
		}), cancelled]);
	} finally {
		signal.removeEventListener("abort", listener);
	}
}
