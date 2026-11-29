import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, test, vi } from "vitest";
import { StylingSection } from "./index";

// The animation hook needs `window.matchMedia`, which jsdom lacks; the open state does not depend on it.
vi.mock("@formkit/auto-animate/react", () => ({ useAutoAnimate: () => [() => {}] }));

const Harness = () => {
  const [open, setOpen] = useState(false);
  return (
    <StylingSection title="Card styling" open={open} setOpen={setOpen}>
      <p>Section body</p>
    </StylingSection>
  );
};

describe("StylingSection", () => {
  // `survey-styling.spec.ts` opens these sections by `[aria-expanded]` and retries until it reads "true",
  // so the trigger must report its state. Without the attribute the spec cannot find the section at all.
  test("reports its open state on the toggle button through aria-expanded", () => {
    render(<Harness />);
    const toggle = screen.getByRole("button", { name: "Card styling" });

    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Section body")).toBeNull();

    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Section body")).toBeInTheDocument();
  });
});
