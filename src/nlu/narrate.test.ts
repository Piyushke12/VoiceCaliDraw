import { describe, expect, it } from "vitest";
import { narrate } from "./narrate";
import { parseFast } from "./fast";

const labels = (s: string, existing: string[] = []) => {
  const n = narrate(s, new Set(existing));
  return n ? n.commands.map((c) => (c.type === "create" ? `+${c.labels.join("|")}` : c.type === "connect" ? `${(c.chain[0] as { label: string }).label}>${(c.chain[1] as { label: string }).label}` : c.type)) : null;
};

describe("narrate", () => {
  it("draws a lone name immediately", () => {
    expect(labels("server")).toEqual(["+Server"]);
    expect(labels("Server.")).toEqual(["+Server"]);
    expect(labels("auth service")).toEqual(["+Auth Service"]);
    expect(labels("and gateway")).toEqual(["+Gateway"]);
    expect(labels("DB")).toEqual(["+DB"]);
  });

  it("reads 'there is …' / 'we have …' lists", () => {
    expect(labels("there is a server")).toEqual(["+Server"]);
    expect(labels("so there is a server and a database")).toEqual(["+Server|Database"]);
    expect(labels("then we have client, gateway and cache")).toEqual(["+Client|Gateway|Cache"]);
    expect(labels("we've got the queue")).toEqual(["+Queue"]);
  });

  it("reads simple connections and only creates what is missing", () => {
    expect(labels("client calls server")).toEqual(["+Client|Server", "Client>Server"]);
    expect(labels("client and gateway call server", ["Server"])).toEqual(["+Client|Gateway", "Client>Server", "Gateway>Server"]);
    expect(labels("the gateway talks to the server", ["Gateway", "Server"])).toEqual(["Gateway>Server"]);
    expect(labels("worker reads from queue")).toEqual(["+Worker|Queue", "Worker>Queue"]);
  });

  it("doesn't draw a second box for a name that is already there", () => {
    expect(narrate("server", new Set(["Server"]))).toEqual({ commands: [], alreadyThere: ["Server"] });
    expect(labels("there is a server and a cache", ["server"])).toEqual(["+Cache"]);
  });

  it("leaves anything with extra meaning to the language model", () => {
    for (const s of [
      "server is using prisma", // inside vs arrow
      "there is a db which is postgres",
      "inside server create cache",
      "it talks to the server", // pronoun
      "make it red",
      "okay", "yes", "thanks", "hello everyone", "right", "so what do you think", // chatter
      "we were talking about the weather yesterday",
      "a blue box", // colour/shape words
      "server and", "connect server", "one two three four",
      "sounds interesting", "blah blah blah", "we are running late", "the build finished", // plain words that aren't components
    ]) expect(narrate(s), s).toBeNull();
  });

  it("a lone name only counts while the user is actively drawing (otherwise the language model decides)", () => {
    expect(narrate("server", new Set(), { bare: false })).toBeNull();
    expect(narrate("there is a server", new Set(), { bare: false })?.commands).toHaveLength(1);
    expect(narrate("client calls server", new Set(), { bare: false })?.commands).toHaveLength(2);
  });

  it("parseFast: rules first, then narration", () => {
    const r = parseFast("make it red");
    expect(r.ok && r.commands[0].type).toBe("style");
    const n = parseFast("server");
    expect(n.ok && n.commands[0].type).toBe("create");
    expect(parseFast("blah blah blah blah").ok).toBe(false);
  });
});

describe("narrate: edits and fragments are not new boxes", () => {
  it("does not draw boxes from edit verbs or garbled edits", () => {
    expect(narrate("uh replace chankbait", new Set(["Client"]))).toBeNull();
    expect(narrate("delete connection", new Set())).toBeNull();
    expect(narrate("rename server", new Set())).toBeNull();
  });
  it("leaves a lone word that overlaps an existing label to the language model", () => {
    expect(narrate("connection", new Set(["HTTP Connection (each chunk)"]))).toBeNull();
    expect(narrate("server", new Set(["Server Pool"]))).toBeNull();
    expect(narrate("connection", new Set(["Client"]))).not.toBeNull();
  });
});
