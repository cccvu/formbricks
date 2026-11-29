import { type Page, expect, test } from "@playwright/test";
import { clickUntilExpanded } from "./utils/click-until";

// Guards the `clickUntil` helpers against the race they exist for: a server-rendered page paints before
// it hydrates, and a click that lands first is dropped. The page is a static fixture, so this spec needs
// no app server, database or login, and it reproduces the race on every run instead of under load.

/**
 * A disclosure button that does nothing until `window.hydrate()` attaches its click handler, the way a
 * server-rendered button does nothing until React hydrates. With `hydrateAfterMs` the page hydrates itself
 * after that delay. `window.toggles` counts the clicks the handler actually ran.
 */
const renderDisclosure = async (page: Page, hydrateAfterMs?: number) => {
  await page.setContent(`
    <button id="trigger" type="button" aria-expanded="false">Section</button>
    <script>
      window.toggles = 0;
      window.hydrate = () => {
        const button = document.getElementById("trigger");
        button.addEventListener("click", () => {
          window.toggles += 1;
          button.setAttribute("aria-expanded", String(button.getAttribute("aria-expanded") !== "true"));
        });
        window.hydrated = true;
      };
      ${hydrateAfterMs === undefined ? "" : `setTimeout(window.hydrate, ${hydrateAfterMs});`}
    </script>
  `);
  return page.getByRole("button", { name: "Section" });
};

test.describe("clickUntil helpers", () => {
  test("a click before hydration is dropped, so one click and no check can leave a section closed", async ({
    page,
  }) => {
    const trigger = await renderDisclosure(page);

    await trigger.click();
    await page.evaluate(() => (window as unknown as { hydrate: () => void }).hydrate());

    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(await page.evaluate(() => (window as unknown as { toggles: number }).toggles)).toBe(0);
  });

  test("clickUntilExpanded opens a section that hydrates late and never toggles an open one closed", async ({
    page,
  }) => {
    const trigger = await renderDisclosure(page, 1000);

    await clickUntilExpanded(trigger);
    await expect(trigger).toHaveAttribute("aria-expanded", "true");

    await clickUntilExpanded(trigger);
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    // One handled click in total: the second call saw the section open and did not click.
    expect(await page.evaluate(() => (window as unknown as { toggles: number }).toggles)).toBe(1);
  });
});
