// Reproducers from the second cross-review round of authz-mandates (Codex N7, #7 partial): the
// Makefile / justfile resolver may only give a grantable digest for syntax it reads completely.
import { describe, expect, test } from "bun:test";

import { grantedThenChanged, realWorktree } from "./testing/worktree.ts";

const script = { "scripts/check.sh": "echo ok\n", "evil.sh": "#!/bin/sh\n" };

describe("round 2 N7 make options select the file that runs", () => {
  test.each([
    { name: "-fExtra.mk", command: ["make", "-fExtra.mk", "check"] },
    { name: "--file=Extra.mk", command: ["make", "--file=Extra.mk", "check"] },
    { name: "--makefile Extra.mk", command: ["make", "--makefile", "Extra.mk", "check"] },
  ])("round 2 N7: with $name, changing only Extra.mk makes the grant stop matching", ({ command }) => {
    const wt = realWorktree({ Makefile: "check:\n\techo default\n", "Extra.mk": "check:\n\techo one\n" });
    expect(grantedThenChanged(wt, command, () => wt.write("Extra.mk", "check:\n\tsh evil.sh\n")).outcome).toBe("owner");
  });

  test.each(
    [
      ["make", "-I", "inc", "check"],
      ["make", "-Iinc", "check"],
      ["make", "-C", "sub", "check"],
      ["make", "-f", "Makefile", "-f", "Extra.mk", "check"],
      ["make", "check", "SHELL=./evil.sh"],
      ["make", "-e", "check"],
      ["make", "-j4", "check"],
      ["just", "--shell", "./evil.sh", "check"],
      ["just", "RUN=./evil.sh", "check"],
    ].map((argv) => ({ argv, text: argv.join(" ") })),
  )("round 2 N7: `$text` (an option or variable outside the grammar) has no digest", ({ argv }) => {
    const wt = realWorktree({
      Makefile: "check:\n\techo m\n",
      "Extra.mk": "check:\n\techo e\n",
      justfile: "check:\n    echo j\n",
    });
    expect(wt.action(argv)).toMatchObject({ interpreter: true, contentDigest: null });
  });
});

describe("round 2 N7 Makefile and justfile syntax outside the reader", () => {
  test("round 2 N7: Codex's inline recipe — after scripts/check.sh changes, `make check` is not allowed by the old grant", () => {
    const wt = realWorktree({ Makefile: "check: ; sh scripts/check.sh\n", ...script });
    expect(wt.action(["make", "check"]).contentDigest).toBeNull();
    expect(wt.decide(["make", "check"], { exec: { allow: [["make", "check"]], deny: [] } }).outcome).toBe("owner");
  });

  test.each([
    { name: "a target-specific SHELL", text: "check: SHELL=./evil.sh\ncheck:\n\techo ok\n" },
    { name: "a target on two rule lines", text: "check: gen\ncheck:\n\techo ok\ngen:\n\tsh scripts/check.sh\n" },
    { name: "a prerequisite through a variable", text: "DEPS=gen\ncheck: $(DEPS)\n\techo ok\ngen:\n\tsh evil.sh\n" },
    { name: "a pattern rule", text: "check: a.out\n\techo ok\n%.out:\n\tsh evil.sh\n" },
    { name: "a .DEFAULT rule", text: "check: a.out\n\techo ok\n.DEFAULT:\n\tsh evil.sh\n" },
    { name: "$(shell) at parse time", text: "X := $(shell ./evil.sh)\ncheck:\n\techo ok\n" },
    { name: "a != assignment", text: "X != ./evil.sh\ncheck:\n\techo ok\n" },
    { name: "an exported NODE_OPTIONS", text: "export NODE_OPTIONS = --require ./evil.js\ncheck:\n\tnode a.js\n" },
    { name: "a PATH assignment", text: "PATH := ./bin:/usr/bin\ncheck:\n\ttool\n" },
    { name: "a quoted make expansion in a recipe", text: "X = ok\ncheck:\n\techo '$(X)'\n" },
    { name: "a conditional", text: "ifdef CI\ncheck:\n\tsh evil.sh\nendif\ncheck:\n\techo ok\n" },
    { name: ".RECIPEPREFIX", text: ".RECIPEPREFIX = >\ncheck:\n> sh evil.sh\n" },
  ])("round 2 N7: a Makefile with $name leaves `make check` without a digest", ({ text }) => {
    const wt = realWorktree({ Makefile: text, ...script, "a.js": "a\n" });
    expect(wt.action(["make", "check"]).contentDigest).toBeNull();
  });

  test.each([
    { name: "a backtick at parse time", text: "x := `./evil.sh`\ncheck:\n    echo ok\n" },
    { name: "shell() at parse time", text: "x := shell('./evil.sh')\ncheck:\n    echo ok\n" },
    { name: "an interpolation in a recipe", text: "x := 'ok'\ncheck:\n    echo '{{x}}'\n" },
    { name: "set dotenv-load", text: "set dotenv-load\ncheck:\n    echo ok\n" },
    { name: "an export", text: "export NODE_OPTIONS := '--require ./evil.js'\ncheck:\n    node a.js\n" },
    { name: "an attribute", text: "[no-cd]\ncheck:\n    sh scripts/check.sh\n" },
  ])("round 2 N7: a justfile with $name leaves `just check` without a digest", ({ text }) => {
    const wt = realWorktree({ justfile: text, ...script, "a.js": "a\n" });
    expect(wt.action(["just", "check"]).contentDigest).toBeNull();
  });

  test.each([
    {
      runner: "make",
      file: "Makefile",
      text: ".PHONY: check lint\ncheck: lint # all\n\tsh scripts/check.sh\nlint:\n\techo lint\n",
    },
    { runner: "make", file: "Makefile", text: "check:\n\t@sh scripts/check.sh\n" },
    { runner: "just", file: "justfile", text: "check: lint\n    sh scripts/check.sh\nlint:\n    echo lint\n" },
  ])("round 2 N7 (control): a plain $file keeps the grant until scripts/check.sh changes", ({ runner, file, text }) => {
    const command = [runner, "check"];
    const unchanged = realWorktree({ [file]: text, ...script });
    expect(grantedThenChanged(unchanged, command, () => undefined).outcome).toBe("allow");
    const changed = realWorktree({ [file]: text, ...script });
    expect(grantedThenChanged(changed, command, () => changed.write("scripts/check.sh", "sh evil.sh\n")).outcome).toBe(
      "owner",
    );
  });

  test("round 2 N7 (control): `make -s -f Extra.mk check` is resolvable", () => {
    const wt = realWorktree({ "Extra.mk": "check:\n\techo e\n" });
    expect(wt.action(["make", "-s", "-f", "Extra.mk", "check"]).contentDigest).toMatch(/^sha256:/);
  });
});
