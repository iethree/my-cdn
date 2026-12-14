import { describe, expect, test } from "bun:test";
import {
  chooseEntry,
  contentTypeFor,
  DOC_SLUG_RE,
  extractTitle,
  makeSlug,
  normalizeDocPath,
  randomSuffix,
  slugifyName,
} from "../src/shared/docs";

describe("slugs", () => {
  test("slugifyName cleans names and drops the extension", () => {
    expect(slugifyName("My Report.md")).toBe("my-report");
    expect(slugifyName("/tmp/out/Café Notes!!.html")).toBe("cafe-notes");
    expect(slugifyName("./some-dir/")).toBe("some-dir");
    expect(slugifyName("...")).toBe("doc");
    expect(slugifyName("")).toBe("doc");
    expect(slugifyName("a".repeat(100)).length).toBe(48);
    expect(slugifyName(`${"a".repeat(47)}-bbb`)).toBe("a".repeat(47));
  });

  test("makeSlug matches DOC_SLUG_RE and is random", () => {
    const a = makeSlug("Report.md");
    expect(a).toMatch(/^report-[a-z0-9]{10}$/);
    expect(DOC_SLUG_RE.test(a)).toBe(true);
    expect(makeSlug("Report.md")).not.toBe(a);
    expect(DOC_SLUG_RE.test(makeSlug("a".repeat(100)))).toBe(true);
  });

  test("DOC_SLUG_RE rejects malformed slugs", () => {
    for (const s of ["report", "report-abc", "-report-abcdefghij", "Report-abcdefghij", "report--abcdefghij", "../x-abcdefghij"]) {
      expect(DOC_SLUG_RE.test(s)).toBe(false);
    }
  });

  test("randomSuffix uses the full alphabet", () => {
    const seen = new Set(Array.from({ length: 200 }, () => randomSuffix()).join(""));
    expect(seen.size).toBe(36);
  });
});

describe("normalizeDocPath", () => {
  test("accepts relative paths", () => {
    expect(normalizeDocPath("index.html")).toBe("index.html");
    expect(normalizeDocPath("./assets/app.js")).toBe("assets/app.js");
    expect(normalizeDocPath("a b/c.png")).toBe("a b/c.png");
  });

  test("rejects anything that could escape or confuse URLs", () => {
    for (const p of ["", "/etc/passwd", "../x", "a/../b", "a/./b", "a//b", "a/", "a\\b", "a?b", "a#b", "50%.png", "a\nb", "x".repeat(301)]) {
      expect(normalizeDocPath(p)).toBeNull();
    }
  });
});

describe("contentTypeFor", () => {
  test("maps known extensions case-insensitively", () => {
    expect(contentTypeFor("index.HTML")).toBe("text/html; charset=utf-8");
    expect(contentTypeFor("a/b.md")).toBe("text/markdown; charset=utf-8");
    expect(contentTypeFor("app.mjs")).toBe("text/javascript; charset=utf-8");
    expect(contentTypeFor("x.svg")).toBe("image/svg+xml");
  });

  test("sniffs unknown extensions for binary content", () => {
    expect(contentTypeFor("notes.clj", new TextEncoder().encode("(ns x)"))).toBe("text/plain; charset=utf-8");
    expect(contentTypeFor("blob.bin", new Uint8Array([1, 0, 2]))).toBe("application/octet-stream");
    expect(contentTypeFor("Makefile")).toBe("text/plain; charset=utf-8");
  });
});

describe("chooseEntry", () => {
  test("prefers index.html, then index.htm, then index.md, then a lone file", () => {
    expect(chooseEntry(["index.md", "index.html", "a.css"])).toBe("index.html");
    expect(chooseEntry(["index.md", "index.htm"])).toBe("index.htm");
    expect(chooseEntry(["index.md", "a.png"])).toBe("index.md");
    expect(chooseEntry(["report.md"])).toBe("report.md");
    expect(chooseEntry(["a.md", "b.md"])).toBeNull();
    expect(chooseEntry(["sub/index.html", "x.css"])).toBeNull();
  });
});

describe("extractTitle", () => {
  test("reads <title> from HTML and the first heading from Markdown", () => {
    expect(extractTitle("text/html; charset=utf-8", "<html><head><title>\n  Q3 &amp; Q4\n</title>")).toBe("Q3 & Q4");
    expect(extractTitle("text/markdown; charset=utf-8", "intro\n## not this\n# The Title ##\n")).toBe("The Title");
    expect(extractTitle("text/markdown; charset=utf-8", "no heading")).toBeNull();
    expect(extractTitle("text/html; charset=utf-8", "<title> </title>")).toBeNull();
    expect(extractTitle("text/plain; charset=utf-8", "# nope")).toBeNull();
  });
});
