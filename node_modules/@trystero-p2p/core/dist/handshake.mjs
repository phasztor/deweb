import { genId, mkErr, toHex } from "./utils.mjs";
import { hashWith } from "./crypto.mjs";
//#region src/handshake.ts
const overlapRoomPasswordErr = mkErr("incorrect password for overlapping room");
const createPasswordHandshake = (password, appId, roomId) => {
	const hashChallenge = (challenge) => hashWith("SHA-256", `${challenge}:${password}:${appId}:${roomId}`).then(toHex);
	const run = async (send, receive, isInitiator) => {
		if (!password) return;
		if (isInitiator) {
			const challenge = genId(36);
			await send({
				__trystero_pw: "challenge",
				c: challenge
			});
			const { data } = await receive();
			if (!data || typeof data !== "object" || data.__trystero_pw !== "response" || typeof data.h !== "string") throw overlapRoomPasswordErr;
			const expected = await hashChallenge(challenge);
			if (data.h !== expected) throw overlapRoomPasswordErr;
			return;
		}
		const { data } = await receive();
		if (!data || typeof data !== "object" || data.__trystero_pw !== "challenge" || typeof data.c !== "string") throw overlapRoomPasswordErr;
		await send({
			__trystero_pw: "response",
			h: await hashChallenge(data.c)
		});
	};
	const compose = (userHandshake) => password || userHandshake ? async (peerId, send, receive, isInitiator) => {
		await run(send, receive, isInitiator);
		await userHandshake?.(peerId, send, receive, isInitiator);
	} : void 0;
	return {
		run,
		compose
	};
};
//#endregion
export { createPasswordHandshake };

//# sourceMappingURL=handshake.mjs.map