import assert from "node:assert/strict";
import { test } from "node:test";
import { mailHtml } from "../src/mail.ts";

const body = (...paragraphs: string[]) =>
    mailHtml({ to: "a@example.com", subject: "S", paragraphs });

test("a mail body's light markup becomes headings, a card, a list, chips and a host button", () => {
    const html = body(
        "# Offers\nChecked **3**, fits `1`.",
        "### Dev, Acme\n**Range:** `20-25k PLN`\nhttps://www.example.com/job/1?a=1&b=2",
        "## Rest\n- one https://example.com/x.\n- two",
    );
    assert.match(html, /<h1 [^>]*>Offers<\/h1><p [^>]*>Checked <strong>3<\/strong>, fits <span /);
    assert.match(
        html,
        /<table [^>]*border-radius:10px[^>]*><tr><td [^>]*><h3 [^>]*>Dev, Acme<\/h3>/,
    );
    assert.match(html, /<strong>Range:<\/strong> <span [^>]*>20-25k PLN<\/span>/);
    assert.match(
        html,
        /<a href="https:\/\/www\.example\.com\/job\/1\?a=1&#38;b=2" [^>]*>example\.com &rarr;/,
    );
    assert.match(
        html,
        /<h2 [^>]*>Rest<\/h2><ul [^>]*><li [^>]*>one <a href="https:\/\/example\.com\/x" /,
    );
    assert.equal(html.match(/<li /g)?.length, 2);
});

test("a mail body cannot bring its own HTML, an image or a link that hides its address", () => {
    const html = body('<img src="https://evil.example/p.png"> [Bank](https://evil.example/login)');
    assert.doesNotMatch(html, /<img|<script/);
    assert.match(html, /&#60;img src=/);
    assert.match(
        html,
        /\[Bank\]\(<a href="https:\/\/evil\.example\/login" [^>]*>https:\/\/evil\.example\/login<\/a>\)/,
    );
});
