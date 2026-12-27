import { describe, expect, it } from "vitest";
import { matchIcon, type IconIndex } from "./match";

const index: IconIndex = {
  server: { label: "Server", keywords: ["server", "host", "machine", "vm"] },
  service: { label: "Application server", keywords: ["server", "application", "service", "backend", "api", "microservice"] },
  cache: { label: "Cache", keywords: ["cache", "caching", "memcached"] },
  redis: { label: "Redis", keywords: ["redis", "cache", "key", "value"] },
  database: { label: "Database", keywords: ["database", "db", "datastore", "sql"] },
  postgres: { label: "PostgreSQL", keywords: ["postgres", "postgresql", "pg"] },
  queue: { label: "Message queue", keywords: ["queue", "message", "mq", "sqs", "broker"] },
  laptop: { label: "Laptop", keywords: ["laptop", "client", "desktop"] },
  nginx: { label: "Nginx", keywords: ["nginx", "proxy", "gateway"] },
};

describe("matchIcon", () => {
  it("matches a whole label to an icon's name", () => {
    expect(matchIcon("Server", index)).toBe("server");
    expect(matchIcon("message queue", index)).toBe("queue");
    expect(matchIcon("Redis", index)).toBe("redis");
  });
  it("matches a word inside a longer label", () => {
    expect(matchIcon("Notification Server", index)).toBe("server");
    expect(matchIcon("Orders DB", index)).toBe("database");
    expect(matchIcon("Task queues", index)).toBe("queue");
  });
  it("prefers the more specific icon", () => {
    expect(matchIcon("Postgres DB", index)).toBe("postgres");
  });
  it("uses keywords that only one icon lists", () => {
    expect(matchIcon("Client", index)).toBe("laptop");
    expect(matchIcon("API Gateway", index)).toBe("nginx");
  });
  it("leaves unknown or ambiguous labels as plain boxes", () => {
    expect(matchIcon("Worker", index)).toBeNull();
    expect(matchIcon("Observer", index)).toBeNull();
    expect(matchIcon("", index)).toBeNull();
  });
});
