import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const capturedInputProps: ComponentProps<"input">[] = [];
vi.mock("~/components/ui/input", () => ({
  Input: (props: ComponentProps<"input">) => {
    capturedInputProps.push(props);
    const { onChange: _onChange, onKeyDown: _onKeyDown, ...rest } = props;
    return <input {...rest} readOnly />;
  },
}));

const { DeviceCodeField } = await import("./DeviceLinkApproval");

afterEach(() => {
  capturedInputProps.length = 0;
});

function renderField(value: string, disabled = false): ComponentProps<"input"> {
  renderToStaticMarkup(
    <DeviceCodeField
      value={value}
      disabled={disabled}
      onValueChange={vi.fn()}
      onSubmit={vi.fn()}
    />,
  );
  const props = capturedInputProps.at(-1);
  if (!props) throw new Error("DeviceCodeField rendered no input");
  return props;
}

function typeIntoField(raw: string): string {
  const captured: string[] = [];
  renderToStaticMarkup(
    <DeviceCodeField
      value=""
      disabled={false}
      onValueChange={(next) => captured.push(next)}
      onSubmit={vi.fn()}
    />,
  );
  const onChange = capturedInputProps.at(-1)?.onChange;
  if (!onChange) throw new Error("DeviceCodeField rendered no change handler");
  onChange({ target: { value: raw } } as never);
  return captured.at(-1) ?? "";
}

describe("DeviceCodeField input normalization", () => {
  it.each([
    ["uppercases what the user types", "abcdefgh", "ABCDEFGH"],
    ["accepts mixed case", "aBcD23gH", "ABCD23GH"],
    ["drops only ambiguous characters", "IO01", ""],
    ["drops ambiguous characters among valid ones", "AIBOC0D1", "ABCD"],
    ["accepts the displayed grouped form when pasted back", "abcd-efgh", "ABCDEFGH"],
    ["stops at the code length", "ABCDEFGHJKLM", "ABCDEFGH"],
  ])("%s", (_name, raw, expected) => {
    expect(typeIntoField(raw)).toBe(expected);
  });
});

describe("DeviceCodeField rendering", () => {
  it("shows the grouped form of a complete code", () => {
    expect(renderField("ABCDEFGH").value).toBe("ABCD-EFGH");
  });

  it("shows partial input as typed", () => {
    expect(renderField("ABC").value).toBe("ABC");
  });
});
