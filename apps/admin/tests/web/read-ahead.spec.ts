import { test, expect } from "@playwright/test";
import { mockLargePolicy } from "./policyStub";
import { openSection } from "../workspaceNav";

test("staff can opt out of reading ahead in course settings", async ({
  page,
  context,
}, testInfo) => {
  await mockLargePolicy(page, context);
  await page.goto("/admin/courses/sorting/releases");
  await openSection(page, "Policy & extensions");
  await page.getByRole("button", { name: "Edit course settings" }).click();
  const setting = page.getByRole("checkbox", { name: /Allow reading ahead/ });
  await expect(setting).toBeChecked();
  await setting.uncheck();
  await expect(setting).not.toBeChecked();
  await setting
    .locator("xpath=ancestor::fieldset")
    .screenshot({ path: testInfo.outputPath("read-ahead.png") });
});
