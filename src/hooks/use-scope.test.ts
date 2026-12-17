// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useScope } from "./use-scope";

const params = vi.hoisted(() => ({ value: {} as Record<string, string> }));
vi.mock("next/navigation", () => ({ useParams: () => params.value }));

describe("useScope", () => {
  it("reads and decodes the org and workspace segments", () => {
    params.value = { org: "a%20b", workspace: "ws1", patientId: "p1" };
    const { result } = renderHook(() => useScope());
    expect(result.current).toEqual({ org: "a b", workspace: "ws1" });
  });

  it("keeps a segment whose encoding is malformed as it is", () => {
    params.value = { org: "a%", workspace: "ws1" };
    const { result } = renderHook(() => useScope());
    expect(result.current).toEqual({ org: "a%", workspace: "ws1" });
  });

  it("returns the same object until a segment changes", () => {
    params.value = { org: "acme", workspace: "ws1" };
    const { result, rerender } = renderHook(() => useScope());
    const first = result.current;

    params.value = { org: "acme", workspace: "ws1", patientId: "p2" };
    rerender();
    expect(result.current).toBe(first);

    params.value = { org: "acme", workspace: "ws2" };
    rerender();
    expect(result.current).toEqual({ org: "acme", workspace: "ws2" });
  });
});
