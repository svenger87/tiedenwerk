import { expect, test } from "@playwright/test";
import { emailPreferenceColumn, emailRecipientFor, smtpPasswordRequired } from "../src/lib/email/preferences";

test.describe("email notification preferences", () => {
  test("maps supported scheduled notification types to person preferences", () => {
    expect(emailPreferenceColumn("shopping_collaborative")).toBe("email_shopping_collaborative");
    expect(emailPreferenceColumn("todo_created")).toBe("email_todo_collaborative");
    expect(emailPreferenceColumn("todo_assigned")).toBe("email_todo_collaborative");
    expect(emailPreferenceColumn("todo_reminder")).toBe("email_todo_reminders");
    expect(emailPreferenceColumn("calendar_reminder")).toBe("email_calendar_reminders");
    expect(emailPreferenceColumn("birthday_reminder")).toBe("email_birthday_reminders");
    expect(emailPreferenceColumn("meal_prep_reminder")).toBe("email_meal_prep_reminders");
    expect(emailPreferenceColumn("unknown")).toBeNull();
  });

  test("requires an enabled person, valid address and enabled category", () => {
    const person = { email: " FAMILY@example.com ", email_notifications_enabled: true, email_calendar_reminders: true };
    expect(emailRecipientFor(person, "calendar_reminder")).toBe("family@example.com");
    expect(emailRecipientFor({ ...person, email_notifications_enabled: false }, "calendar_reminder")).toBeNull();
    expect(emailRecipientFor({ ...person, email_calendar_reminders: false }, "calendar_reminder")).toBeNull();
    expect(emailRecipientFor({ ...person, email: "bad-address" }, "calendar_reminder")).toBeNull();
    expect(emailRecipientFor({ ...person, email: "a@b.example>,<c@d.example" }, "calendar_reminder")).toBeNull();
    expect(emailRecipientFor(person, "unsupported_type")).toBeNull();
  });

  test("requires a fresh SMTP password when the server identity changes", () => {
    const previous = { host: "smtp.example.com", port: 587, username: "family@example.com" };
    expect(smtpPasswordRequired(previous, previous)).toBe(false);
    expect(smtpPasswordRequired(previous, { ...previous, host: "smtp.other.example" })).toBe(true);
    expect(smtpPasswordRequired(previous, { ...previous, port: 465 })).toBe(true);
    expect(smtpPasswordRequired(previous, { ...previous, username: "other@example.com" })).toBe(true);
    expect(smtpPasswordRequired(null, previous)).toBe(true);
  });
});
