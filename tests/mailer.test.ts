import { describe, expect, it } from "vitest";
import type { SESv2Client } from "@aws-sdk/client-sesv2";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { memberships } from "@/db/schema";
import { createSale } from "@/domain/customers";
import { adminSendReset, inviteUser, requestPasswordReset } from "@/domain/users";
import { SesMailer } from "@/lib/mail/mailer";
import { as, mailer, makeEvent } from "./helpers";

describe("SES mailer", () => {
  it("sends plain-text mail from the configured address with the reply-to set", async () => {
    const sent: unknown[] = [];
    const client = { send: async (cmd: { input: unknown }) => void sent.push(cmd.input) } as unknown as SESv2Client;
    const mailer = new SesMailer("Yoculan Tickets <tickets@yoculantickets.com>", "admin@yoculantickets.com", client);
    await mailer.send({ to: "ann@buyer.test", subject: "Your tickets", text: "Hello" });
    expect(sent).toEqual([
      {
        FromEmailAddress: "Yoculan Tickets <tickets@yoculantickets.com>",
        Destination: { ToAddresses: ["ann@buyer.test"] },
        ReplyToAddresses: ["admin@yoculantickets.com"],
        Content: {
          Simple: {
            Subject: { Data: "Your tickets", Charset: "UTF-8" },
            Body: { Text: { Data: "Hello", Charset: "UTF-8" } },
          },
        },
      },
    ]);
  });
});

describe("when an email can't be sent", () => {
  it("an admin's reset link reports a plain message instead of crashing", async () => {
    const { event, admin, seller } = await makeEvent();
    mailer().failNext = "Email address is not verified.";
    await expect(adminSendReset(as(admin), event.id, seller.id)).rejects.toThrow(/couldn't be sent/);
  });

  it("the forgot-password form still looks the same to the person asking", async () => {
    const { seller } = await makeEvent();
    mailer().failNext = "Throttling";
    await expect(requestPasswordReset(seller.email)).resolves.toBeUndefined();
  });

  it("a failed invitation grants no access, so it can simply be sent again", async () => {
    const { event, admin } = await makeEvent();
    mailer().failNext = "Access denied";
    const input = { name: "Nina New", email: "nina@example.org", role: "ticket_seller" as const };
    await expect(inviteUser(as(admin), event.id, input)).rejects.toThrow(/couldn't be sent/);
    const rows = await db.select().from(memberships).where(and(eq(memberships.eventId, event.id)));
    expect(rows.some((m) => m.role === "ticket_seller" && m.userId !== undefined && m.invitedBy === admin.id)).toBe(false);
    await inviteUser(as(admin), event.id, input);
    expect(mailer().last("nina@example.org")?.subject).toContain("Invitation");
  });

  it("a sale still succeeds if the buyer page email fails", async () => {
    const { event, seller } = await makeEvent();
    mailer().failNext = "Service unavailable";
    const r = await createSale(as(seller), event.id, {
      ticketType: "seated",
      payment: "unpaid",
      people: [{ name: "Ann Buyer", email: "ann@example.org" }],
    });
    expect(r.status).toBe("created");
  });
});
