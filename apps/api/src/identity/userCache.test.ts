import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { IdentityProviderError, type IdentityUser } from "./interfaces";
import {
  clearUserCache,
  getCachedUser,
  invalidateUserCache,
  userCacheSize,
  type UserCacheDeps,
} from "./userCache";

function makeDeps(start = 1_000_000) {
  const users = new Map<string, IdentityUser>();
  let failure: Error | undefined;
  const clock = { now: start };
  const lookups: string[] = [];
  const deps: UserCacheDeps = {
    async getUser(userId) {
      lookups.push(userId);
      if (failure) throw failure;
      const user = users.get(userId);
      if (!user) throw new IdentityProviderError(404, "User not found");
      return { ...user };
    },
    now: () => clock.now,
  };
  return {
    deps,
    users,
    clock,
    lookups,
    failNext(error: Error | undefined) {
      failure = error;
    },
  };
}

function deferredLookup(user: IdentityUser) {
  const calls: Array<{ resolve(): void; reject(error: Error): void }> = [];
  const deps: UserCacheDeps = {
    getUser: () =>
      new Promise<IdentityUser>((resolve, reject) => {
        calls.push({ resolve: () => resolve({ ...user }), reject });
      }),
    now: () => 1_000_000,
  };
  return { deps, calls };
}

beforeEach(clearUserCache);
afterEach(clearUserCache);

describe("user cache", () => {
  it("serves a repeat lookup from cache until the entry ages past its TTL", async () => {
    const provider = makeDeps();
    provider.users.set("user_1", { id: "user_1", email: "ada@example.com" });

    await getCachedUser(provider.deps, "user_1");
    provider.users.set("user_1", { id: "user_1", email: "renamed@example.com" });
    provider.clock.now += 59_999;
    await expect(getCachedUser(provider.deps, "user_1")).resolves.toMatchObject({
      email: "ada@example.com",
    });
    expect(provider.lookups).toEqual(["user_1"]);

    provider.clock.now += 1;
    await expect(getCachedUser(provider.deps, "user_1")).resolves.toMatchObject({
      email: "renamed@example.com",
    });
    expect(provider.lookups).toEqual(["user_1", "user_1"]);
  });

  it("does not trust an entry the clock has moved behind", async () => {
    const provider = makeDeps();
    provider.users.set("user_1", { id: "user_1", email: "ada@example.com" });

    await getCachedUser(provider.deps, "user_1");
    provider.clock.now -= 1;
    await getCachedUser(provider.deps, "user_1");

    expect(provider.lookups).toHaveLength(2);
  });

  it("caches per user rather than globally", async () => {
    const provider = makeDeps();
    provider.users.set("user_1", { id: "user_1", email: "a@example.com" });
    provider.users.set("user_2", { id: "user_2", email: "b@example.com" });

    await expect(getCachedUser(provider.deps, "user_1")).resolves.toMatchObject({
      email: "a@example.com",
    });
    await expect(getCachedUser(provider.deps, "user_2")).resolves.toMatchObject({
      email: "b@example.com",
    });
    expect(provider.lookups).toEqual(["user_1", "user_2"]);
  });

  it("a fresh read bypasses the cached entry and refills it", async () => {
    const provider = makeDeps();
    provider.users.set("user_1", { id: "user_1", email: "ada@example.com" });
    await getCachedUser(provider.deps, "user_1");
    provider.users.set("user_1", { id: "user_1", email: "renamed@example.com" });

    await expect(getCachedUser(provider.deps, "user_1", { fresh: true })).resolves.toMatchObject({
      email: "renamed@example.com",
    });
    await expect(getCachedUser(provider.deps, "user_1")).resolves.toMatchObject({
      email: "renamed@example.com",
    });
    expect(provider.lookups).toHaveLength(2);
  });

  it("propagates a 404 unchanged, caches nothing, and evicts the existing entry", async () => {
    const provider = makeDeps();
    await expect(getCachedUser(provider.deps, "user_gone")).rejects.toMatchObject({
      status: 404,
    });
    await expect(getCachedUser(provider.deps, "user_gone")).rejects.toBeInstanceOf(
      IdentityProviderError,
    );
    expect(provider.lookups).toEqual(["user_gone", "user_gone"]);

    provider.users.set("user_1", { id: "user_1", email: "ada@example.com" });
    await getCachedUser(provider.deps, "user_1");
    provider.users.delete("user_1");
    const deleted = await getCachedUser(provider.deps, "user_1", { fresh: true }).catch(
      (error: unknown) => error,
    );
    expect(deleted).toBeInstanceOf(IdentityProviderError);
    expect(deleted).toMatchObject({ status: 404 });
    await expect(getCachedUser(provider.deps, "user_1")).rejects.toMatchObject({ status: 404 });
    expect(provider.lookups.filter((id) => id === "user_1")).toHaveLength(3);
  });

  it("caches nothing on a non-404 failure and keeps an existing entry", async () => {
    const provider = makeDeps();
    provider.users.set("user_1", { id: "user_1", email: "ada@example.com" });
    provider.failNext(new IdentityProviderError(503, "Provider outage"));
    await expect(getCachedUser(provider.deps, "user_1")).rejects.toMatchObject({ status: 503 });
    provider.failNext(undefined);
    await getCachedUser(provider.deps, "user_1");
    expect(provider.lookups).toHaveLength(2);

    provider.failNext(new Error("socket hang up"));
    await expect(getCachedUser(provider.deps, "user_1", { fresh: true })).rejects.toThrow(
      "socket hang up",
    );
    provider.failNext(undefined);
    await expect(getCachedUser(provider.deps, "user_1")).resolves.toMatchObject({
      email: "ada@example.com",
    });
    expect(provider.lookups).toHaveLength(3);
  });

  it("answers a plain read from the expired entry when the provider fails", async () => {
    const provider = makeDeps();
    provider.users.set("user_1", { id: "user_1", email: "ada@example.com" });
    await getCachedUser(provider.deps, "user_1");

    for (const failure of [
      new IdentityProviderError(503, "Provider outage"),
      new IdentityProviderError(504, "Provider timed out"),
      new Error("The operation was aborted due to timeout"),
    ]) {
      provider.clock.now += 60_000;
      provider.failNext(failure);
      const asked = provider.lookups.length;
      await expect(getCachedUser(provider.deps, "user_1")).resolves.toMatchObject({
        email: "ada@example.com",
      });
      expect(provider.lookups).toHaveLength(asked + 1);
    }

    provider.failNext(undefined);
    provider.users.set("user_1", { id: "user_1", email: "renamed@example.com" });
    await expect(getCachedUser(provider.deps, "user_1")).resolves.toMatchObject({
      email: "renamed@example.com",
    });
  });

  it("stops answering from an expired entry once it is older than the stale window", async () => {
    const provider = makeDeps();
    provider.users.set("user_1", { id: "user_1", email: "ada@example.com" });
    await getCachedUser(provider.deps, "user_1");
    provider.failNext(new IdentityProviderError(503, "Provider outage"));

    provider.clock.now += 10 * 60_000 - 1;
    await expect(getCachedUser(provider.deps, "user_1")).resolves.toMatchObject({
      email: "ada@example.com",
    });
    provider.clock.now += 1;
    await expect(getCachedUser(provider.deps, "user_1")).rejects.toMatchObject({ status: 503 });
  });

  it("never answers a fresh read from an expired or current entry", async () => {
    const provider = makeDeps();
    provider.users.set("user_1", { id: "user_1", email: "ada@example.com" });
    await getCachedUser(provider.deps, "user_1");
    provider.failNext(new IdentityProviderError(503, "Provider outage"));

    await expect(getCachedUser(provider.deps, "user_1", { fresh: true })).rejects.toMatchObject({
      status: 503,
    });
    provider.clock.now += 60_000;
    await expect(getCachedUser(provider.deps, "user_1", { fresh: true })).rejects.toMatchObject({
      status: 503,
    });
  });

  it("does not answer a deleted account from the expired entry", async () => {
    const provider = makeDeps();
    provider.users.set("user_1", { id: "user_1", email: "ada@example.com" });
    await getCachedUser(provider.deps, "user_1");
    provider.users.delete("user_1");
    provider.clock.now += 60_000;

    await expect(getCachedUser(provider.deps, "user_1")).rejects.toMatchObject({ status: 404 });
    provider.failNext(new IdentityProviderError(503, "Provider outage"));
    await expect(getCachedUser(provider.deps, "user_1")).rejects.toMatchObject({ status: 503 });
  });

  it("shares one provider call between concurrent cold reads", async () => {
    const gate = deferredLookup({ id: "user_1", email: "ada@example.com" });
    const reads = [
      getCachedUser(gate.deps, "user_1"),
      getCachedUser(gate.deps, "user_1"),
      getCachedUser(gate.deps, "user_1"),
    ];
    expect(gate.calls).toHaveLength(1);
    gate.calls[0]!.resolve();
    for (const user of await Promise.all(reads))
      expect(user).toMatchObject({ email: "ada@example.com" });
    await getCachedUser(gate.deps, "user_1");
    expect(gate.calls).toHaveLength(1);
  });

  it("gives every sharer of a failed cold read the failure, and retries afterwards", async () => {
    const gate = deferredLookup({ id: "user_1", email: "ada@example.com" });
    const reads = [getCachedUser(gate.deps, "user_1"), getCachedUser(gate.deps, "user_1")];
    gate.calls[0]!.reject(new IdentityProviderError(503, "Provider outage"));
    for (const result of await Promise.allSettled(reads))
      expect(result).toMatchObject({ status: "rejected", reason: { status: 503 } });

    const retry = getCachedUser(gate.deps, "user_1");
    expect(gate.calls).toHaveLength(2);
    gate.calls[1]!.resolve();
    await expect(retry).resolves.toMatchObject({ email: "ada@example.com" });
  });

  it("makes a fresh read ask the provider itself while a plain read is in flight", async () => {
    const gate = deferredLookup({ id: "user_1", email: "ada@example.com" });
    const plain = getCachedUser(gate.deps, "user_1");
    const fresh = getCachedUser(gate.deps, "user_1", { fresh: true });
    expect(gate.calls).toHaveLength(2);

    gate.calls[0]!.reject(new IdentityProviderError(503, "Provider outage"));
    await expect(plain).rejects.toMatchObject({ status: 503 });
    gate.calls[1]!.resolve();
    await expect(fresh).resolves.toMatchObject({ email: "ada@example.com" });

    const both = [
      getCachedUser(gate.deps, "user_1", { fresh: true }),
      getCachedUser(gate.deps, "user_1", { fresh: true }),
    ];
    expect(gate.calls).toHaveLength(4);
    gate.calls[2]!.resolve();
    gate.calls[3]!.resolve();
    await Promise.all(both);
  });

  it("starts a new lookup after a live 404 even if an older lookup is pending", async () => {
    const gate = deferredLookup({ id: "user_1", email: "ada@example.com" });
    const earlier = getCachedUser(gate.deps, "user_1");
    const fresh = getCachedUser(gate.deps, "user_1", { fresh: true });
    const deleted = new IdentityProviderError(404, "User not found");
    gate.calls[1]!.reject(deleted);
    await expect(fresh).rejects.toBe(deleted);

    const later = getCachedUser(gate.deps, "user_1");
    gate.calls[2]?.reject(deleted);
    gate.calls[0]!.resolve();
    await expect(later).rejects.toBe(deleted);
    await earlier;
  });

  it.each(["profile", "404"] as const)(
    "keeps a fresh profile when an older lookup returns a late %s",
    async (response) => {
      const old = deferredLookup({ id: "user_1", email: "old@example.com" });
      const provider = makeDeps();
      const updated = { id: "user_1", email: "new@example.com" };
      provider.users.set(updated.id, updated);
      const earlier = getCachedUser(old.deps, updated.id);
      await getCachedUser(provider.deps, updated.id, { fresh: true });

      if (response === "404") {
        const missing = new IdentityProviderError(404, "User not found");
        old.calls[0]!.reject(missing);
        await expect(earlier).rejects.toBe(missing);
      } else {
        old.calls[0]!.resolve();
        await expect(earlier).resolves.toMatchObject({ email: "old@example.com" });
      }

      await expect(getCachedUser(provider.deps, updated.id)).resolves.toEqual(updated);
      expect(provider.lookups).toEqual([updated.id]);
    },
  );

  it.each(["invalidation", "404"] as const)(
    "refills a profile despite an unrelated user's %s",
    async (drop) => {
      const provider = makeDeps();
      provider.users.set("user_1", { id: "user_1", email: "old@example.com" });
      provider.users.set("user_2", { id: "user_2", email: "other@example.com" });
      await getCachedUser(provider.deps, "user_1");
      await getCachedUser(provider.deps, "user_2");
      const updated = { id: "user_1", email: "new@example.com" };
      const gate = deferredLookup(updated);
      const refill = getCachedUser(gate.deps, updated.id, { fresh: true });
      if (drop === "invalidation") {
        invalidateUserCache("user_2");
      } else {
        provider.users.delete("user_2");
        await expect(getCachedUser(provider.deps, "user_2", { fresh: true })).rejects.toMatchObject(
          {
            status: 404,
          },
        );
      }
      gate.calls[0]!.resolve();
      await expect(refill).resolves.toEqual(updated);
      await expect(getCachedUser(provider.deps, updated.id)).resolves.toEqual(updated);
      expect(userCacheSize()).toBe(1);
    },
  );

  it("keeps a successful refill when a newer request fails transiently", async () => {
    const updated = { id: "user_1", email: "new@example.com" };
    const gate = deferredLookup(updated);
    const refill = getCachedUser(gate.deps, updated.id, { fresh: true });
    const retry = getCachedUser(gate.deps, updated.id, { fresh: true });
    gate.calls[1]!.reject(new IdentityProviderError(503, "Provider outage"));
    await expect(retry).rejects.toMatchObject({ status: 503 });
    gate.calls[0]!.resolve();
    await refill;
    await expect(getCachedUser(makeDeps().deps, updated.id)).resolves.toEqual(updated);
  });

  it.each([invalidateUserCache, clearUserCache])(
    "ignores a late 404 from before %s while a replacement lookup is running",
    async (drop) => {
      const gate = deferredLookup({ id: "user_1", email: "new@example.com" });
      const earlier = getCachedUser(gate.deps, "user_1");
      drop("user_1");
      const replacement = getCachedUser(gate.deps, "user_1");
      gate.calls[0]!.reject(new IdentityProviderError(404, "User not found"));
      await expect(earlier).rejects.toMatchObject({ status: 404 });
      const joined = getCachedUser(gate.deps, "user_1");
      expect(gate.calls).toHaveLength(2);
      gate.calls[1]!.resolve();
      await Promise.all([replacement, joined]);
      expect(userCacheSize()).toBe(1);
    },
  );

  it("lets a plain read share a fresh read already in flight", async () => {
    const gate = deferredLookup({ id: "user_1", email: "ada@example.com" });
    const fresh = getCachedUser(gate.deps, "user_1", { fresh: true });
    const plain = getCachedUser(gate.deps, "user_1");
    expect(gate.calls).toHaveLength(1);
    gate.calls[0]!.resolve();
    await expect(Promise.all([fresh, plain])).resolves.toHaveLength(2);
  });

  it("does not re-cache a user from a lookup that was in flight when the entry was invalidated", async () => {
    const gate = deferredLookup({ id: "user_1", email: "ada@example.com" });
    const racing = getCachedUser(gate.deps, "user_1");
    invalidateUserCache("user_1");
    const later = getCachedUser(gate.deps, "user_1");
    expect(gate.calls).toHaveLength(2);
    gate.calls[0]!.resolve();
    await racing;
    expect(userCacheSize()).toBe(0);
    gate.calls[1]!.resolve();
    await later;
    expect(userCacheSize()).toBe(1);
  });

  it("evicts entries older than the stale window as later lookups pass by", async () => {
    const provider = makeDeps();
    for (let index = 0; index < 40; index += 1) {
      const id = `user_${index}`;
      provider.users.set(id, { id, email: `${id}@example.com` });
      await getCachedUser(provider.deps, id);
    }
    expect(userCacheSize()).toBe(40);

    provider.clock.now += 10 * 60_000 - 1;
    for (let pass = 0; pass < 10; pass += 1) await getCachedUser(provider.deps, "user_0");
    expect(userCacheSize()).toBe(40);

    provider.clock.now += 1;
    for (let pass = 0; pass < 10; pass += 1) await getCachedUser(provider.deps, "user_0");
    expect(userCacheSize()).toBe(1);
  });

  it("invalidateUserCache forces only that user's next lookup back to the provider", async () => {
    const provider = makeDeps();
    provider.users.set("user_1", { id: "user_1", email: "a@example.com" });
    provider.users.set("user_2", { id: "user_2", email: "b@example.com" });
    await getCachedUser(provider.deps, "user_1");
    await getCachedUser(provider.deps, "user_2");

    invalidateUserCache("user_1");
    await getCachedUser(provider.deps, "user_1");
    await getCachedUser(provider.deps, "user_2");

    expect(provider.lookups).toEqual(["user_1", "user_2", "user_1"]);
  });
});
