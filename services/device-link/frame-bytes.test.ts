import { describe, expect, it } from "vitest";
import { frameBytes } from "./frame-bytes.ts";

describe("设备帧字节边界", () => {
  it("复用 ws Buffer 的精确切片，不复制整帧或读取底层前后字节", () => {
    const backing = Buffer.from("before|合成帧|after", "utf8");
    const frame = backing.subarray(7, backing.length - 6);
    expect(frameBytes(frame)).toBe(frame);
    expect(frameBytes(frame).toString("utf8")).toBe("合成帧");
  });

  it("ArrayBuffer 继续使用同一份字节视图", () => {
    const array = new ArrayBuffer(4);
    const view = new Uint8Array(array);
    view.set([1, 2, 3, 4]);
    const frame = frameBytes(array);
    expect([...frame]).toEqual([1, 2, 3, 4]);
    view[1] = 9;
    expect(frame[1]).toBe(9);
  });

  it("分段 RawData 仍按原顺序归一化，不改写任何来源切片", () => {
    const source = Buffer.from("discard|payload|tail");
    const parts = [source.subarray(8, 11), source.subarray(11, 15)];
    const frame = frameBytes(parts);
    expect(frame.toString()).toBe("payload");
    expect(source.toString()).toBe("discard|payload|tail");
    expect(frameBytes([]).length).toBe(0);
  });
});
