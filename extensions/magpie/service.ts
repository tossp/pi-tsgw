import type { GatewayCatalogService } from "#tsgw/models/gateway-catalog-service";
import {
	parseMagpieLimit, parseMagpieMe, parseMagpieUsageRequests,
	type MagpieLimitInfo, type MagpieMe, type MagpieUsageRequests,
} from "./me.ts";

export interface MagpieRequest { root: string; headers: Headers; }
export interface MagpieSnapshot<T> { data?: T; fetchedAt?: number; error?: string; status?: number; }
interface Task<T> { controller: AbortController; waiters: number; promise: Promise<MagpieSnapshot<T>>; }
interface Resource<T> { snapshot: MagpieSnapshot<T>; attemptedAt?: number; task?: Task<T>; }
interface MagpieState {
	me: Resource<MagpieMe>;
	limit: Resource<MagpieLimitInfo>;
	usage: Resource<MagpieUsageRequests>;
	listeners: Set<() => void>;
}
const TTL = 60_000;
const resource = <T>(): Resource<T> => ({ snapshot: {} });
const createState = (): MagpieState => ({ me: resource(), limit: resource(), usage: resource(), listeners: new Set() });

type Parser<T> = (value: unknown) => T;

export function createMagpieService(catalog: Pick<GatewayCatalogService, "valid" | "isMagpie">,
	fetcher: typeof fetch = (...args) => globalThis.fetch(...args), now = Date.now, state = createState()) {
	const valid = () => catalog.valid() && catalog.isMagpie();
	function start<T>(target: Resource<T>, request: MagpieRequest, path: string, parse: Parser<T>, signal?: AbortSignal): Task<T> {
		const controller = new AbortController();
		const task: Task<T> = { controller, waiters: 0, promise: Promise.resolve(target.snapshot) };
		target.attemptedAt = now();
		task.promise = (async () => {
			let timedOut = false;
			const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 5_000);
			let status: number | undefined;
			let result: MagpieSnapshot<T>;
			try {
				const response = await fetcher(`${request.root}/v1/magpie/${path}`, {
					method: "GET", headers: request.headers, signal: controller.signal, redirect: "error",
				});
				status = response.status;
				if (!response.ok) throw new Error();
				result = { data: parse(await response.json()), fetchedAt: now() };
			} catch {
				result = { status, error: status ? `Magpie 查询失败（HTTP ${status}）。` : "Magpie 查询失败或超时。" };
			} finally { clearTimeout(timer); }
			if (!valid()) return {};
			if ((controller.signal.aborted && !timedOut) || signal?.aborted) return target.snapshot;
			target.snapshot = result;
			for (const listener of state.listeners) listener();
			return result;
		})().finally(() => { if (target.task === task) target.task = undefined; });
		target.task = task;
		return task;
	}
	async function read<T>(target: Resource<T>, request: MagpieRequest, path: string, parse: Parser<T>, options: { force?: boolean; signal?: AbortSignal } = {}) {
		if (!valid() || options.signal?.aborted) return {} as MagpieSnapshot<T>;
		if (target.task) return wait(target.task, options.signal);
		if (!options.force && target.snapshot.fetchedAt !== undefined && now() - target.snapshot.fetchedAt < TTL)
			return target.snapshot;
		return wait(start(target, request, path, parse, options.signal), options.signal);
	}
	return {
		valid,
		subscribe(listener: () => void): () => void { state.listeners.add(listener); return () => state.listeners.delete(listener); },
		me: (): MagpieSnapshot<MagpieMe> => valid() ? state.me.snapshot : {},
		limit: (): MagpieSnapshot<MagpieLimitInfo> => valid() ? state.limit.snapshot : {},
		usage: (): MagpieSnapshot<MagpieUsageRequests> => valid() ? state.usage.snapshot : {},
		readMe: (request: MagpieRequest, options?: { force?: boolean; signal?: AbortSignal }) => read(state.me, request, "me", parseMagpieMe, options),
		readLimit: (request: MagpieRequest, options?: { force?: boolean; signal?: AbortSignal }) => read(state.limit, request, "limit", parseMagpieLimit, options),
		readUsage: (request: MagpieRequest, options?: { force?: boolean; signal?: AbortSignal }) =>
			read(state.usage, request, "usage/requests?period=month&limit=20", parseMagpieUsageRequests, options),
	};
}

function wait<T>(task: Task<T>, signal?: AbortSignal): Promise<MagpieSnapshot<T>> {
	task.waiters++;
	return new Promise(resolve => {
		let done = false;
		const finish = (result: MagpieSnapshot<T>) => {
			if (done) return;
			done = true;
			signal?.removeEventListener("abort", abort);
			task.waiters--;
			resolve(result);
		};
		const abort = () => { finish({}); if (task.waiters === 0) task.controller.abort(); };
		task.promise.then(finish, () => finish({ error: "Magpie 查询失败。" }));
		if (signal?.aborted) abort(); else signal?.addEventListener("abort", abort, { once: true });
	});
}

export type MagpieService = ReturnType<typeof createMagpieService>;
const SHARED = Symbol.for("pi-tsgw:magpie-state");
const instances = new WeakMap<object, MagpieService>();
export function getMagpieService(catalog: GatewayCatalogService): MagpieService {
	const globals = globalThis as typeof globalThis & { [SHARED]?: WeakMap<object, MagpieState> };
	const states = globals[SHARED] ??= new WeakMap();
	const identity = catalog.identity;
	let state = states.get(identity);
	if (!state) states.set(identity, state = createState());
	let service = instances.get(identity);
	if (!service) instances.set(identity, service = createMagpieService(catalog, undefined, undefined, state));
	return service;
}
