import { type Page, expect, test } from "@playwright/test";
import { activateSurvey } from "./utils/helper";

// Guards `activateSurvey` on both kinds of instance: one where survey visibility can be managed (the
// editor shows "Collaborate" and asks who can view the survey) and one where it cannot (activation goes
// straight to the summary page). Each real run exercises only one of them, so the page here is a static
// fixture of the editor's menu bar, with the roles, names and toast class the helper looks for. It needs
// no app server, database or login.

const EDITOR_URL = "http://editor.test/workspaces/w/surveys/s/edit";

type TOnActivate = "navigate" | "toast" | "dialog";

/**
 * Serves an editor menu bar. `collaborate` renders the Collaborate button. Clicking Activate then
 * navigates to the summary page, shows an error toast, or opens the "Who can view" dialog; the dialog's
 * own Activate records the choice in `window.visibility` and then navigates.
 */
const openEditor = async (
  page: Page,
  { collaborate, onActivate }: { collaborate: boolean; onActivate: TOnActivate }
) => {
  await page.route("http://editor.test/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html>
        <html><body>
          <div id="menu-bar">
            ${collaborate ? '<button type="button">Collaborate</button>' : ""}
            <button type="button" id="trigger">Activate</button>
          </div>
          <div role="dialog" aria-modal="true" aria-labelledby="dialog-title" id="dialog" hidden>
            <h2 id="dialog-title">Who can view this survey in your workspace?</h2>
            <div role="radiogroup">
              <button type="button" role="radio" aria-checked="false" id="restricted" value="restricted"></button>
              <label for="restricted">Restricted <span>Only the owner can see this survey.</span></label>
              <button type="button" role="radio" aria-checked="false" id="workspace" value="workspace"></button>
              <label for="workspace">Visible to Acme <span>Everyone in Acme can see this survey.</span></label>
            </div>
            <button type="button" id="confirm" disabled>Activate</button>
          </div>
          <div id="toaster"></div>
          <script>
            const toSummary = () => history.pushState({}, "", "/workspaces/w/surveys/s/summary?success=true");
            const dialog = document.getElementById("dialog");
            const menuBar = document.getElementById("menu-bar");
            document.getElementById("trigger").addEventListener("click", () => {
              const onActivate = ${JSON.stringify(onActivate)};
              if (onActivate === "navigate") setTimeout(toSummary, 200);
              if (onActivate === "toast") {
                document.getElementById("toaster").innerHTML =
                  '<div class="formbricks__toast__error" role="status" aria-live="polite"><div>Fix the survey</div></div>';
              }
              if (onActivate === "dialog") {
                // A modal dialog hides the rest of the page from assistive technology, as Radix does.
                menuBar.setAttribute("aria-hidden", "true");
                dialog.hidden = false;
              }
            });
            for (const radio of dialog.querySelectorAll('[role="radio"]')) {
              radio.addEventListener("click", () => {
                for (const other of dialog.querySelectorAll('[role="radio"]')) {
                  other.setAttribute("aria-checked", String(other === radio));
                }
                document.getElementById("confirm").disabled = false;
              });
            }
            document.getElementById("confirm").addEventListener("click", () => {
              window.visibility = dialog.querySelector('[aria-checked="true"]').value;
              setTimeout(() => {
                dialog.hidden = true;
                menuBar.removeAttribute("aria-hidden");
                toSummary();
              }, 200);
            });
          </script>
        </body></html>`,
    })
  );
  await page.goto(EDITOR_URL);
};

test.describe("activateSurvey", () => {
  test("without Collaborate, it waits for the editor to reach the summary page", async ({ page }) => {
    await openEditor(page, { collaborate: false, onActivate: "navigate" });

    await activateSurvey(page);

    expect(page.url()).toBe("http://editor.test/workspaces/w/surveys/s/summary?success=true");
  });

  test("with Collaborate, it answers the dialog with the workspace and waits for it to close", async ({
    page,
  }) => {
    await openEditor(page, { collaborate: true, onActivate: "dialog" });

    await activateSurvey(page);

    expect(await page.evaluate(() => (window as unknown as { visibility: string }).visibility)).toBe(
      "workspace"
    );
    await expect(page.getByRole("dialog")).toBeHidden();
  });

  test("without Collaborate, it fails with the message of the editor's error toast", async ({ page }) => {
    await openEditor(page, { collaborate: false, onActivate: "toast" });

    await expect(activateSurvey(page)).rejects.toThrow("Activate was rejected by the editor: Fix the survey");
  });

  test("without Collaborate, a dialog asking who can view the survey fails the activation", async ({
    page,
  }) => {
    await openEditor(page, { collaborate: false, onActivate: "dialog" });

    await expect(activateSurvey(page)).rejects.toThrow(
      "asked who can view the survey, but the editor showed no Collaborate button"
    );
  });

  test("with Collaborate, activating without the dialog fails", async ({ page }) => {
    await openEditor(page, { collaborate: true, onActivate: "navigate" });

    // The dialog is required wherever visibility can be managed; this waits out the expect timeout.
    await expect(activateSurvey(page)).rejects.toThrow(/toBeVisible/);
  });
});
