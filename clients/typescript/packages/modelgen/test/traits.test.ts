// The standard traits: the definitions and spec/traits.md say the same thing.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AddressSchema } from "@openanalyticsevents/proto/oae/v1/traits_pb.ts";
import { GroupTraitsSchema } from "@openanalyticsevents/proto/oae/v1/traits_pb.ts";
import { OrganizationSchema } from "@openanalyticsevents/proto/oae/v1/traits_pb.ts";
import { UserTraitsSchema } from "@openanalyticsevents/proto/oae/v1/traits_pb.ts";
import { SPEC } from "@openanalyticsevents/spec";
import { type DescMessage, ScalarType } from "@bufbuild/protobuf";
import { describe, expect, it } from "vitest";

/** The rows of a table of spec/traits.md: the backticked name of the first cell, and the other cells. */
function rows(heading: string): [name: string, cells: string[]][] {
  const section = readFileSync(join(SPEC, "traits.md"), "utf8")
    .split(`\n## ${heading}\n`)[1]!
    .split("\n## ")[0]!;
  return section
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .slice(2)
    .map((line) =>
      line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim()),
    )
    .map((cells) => [cells[0]!.replace(/`/g, ""), cells]);
}

/** The fields of a message by their JSON name, with the type as traits.md writes it. */
function fields(message: DescMessage): Map<string, string> {
  return new Map(
    message.fields.map((field) => [
      field.jsonName,
      field.scalar === undefined
        ? field.message!.name!
        : field.scalar === ScalarType.INT32
          ? "integer"
          : "string",
    ]),
  );
}

describe("the standard traits", () => {
  it("of a user are the fields of UserTraits, with the documented types", () => {
    const documented = rows("User traits");
    const defined = fields(UserTraitsSchema);
    expect([...documented.map(([name]) => name)]).toEqual([...defined.keys()]);
    for (const [name, cells] of documented) expect(defined.get(name), name).toBe(cells[1]);
  });

  it("of a group are the fields of GroupTraits, with the documented types", () => {
    const documented = rows("Group traits");
    const defined = fields(GroupTraitsSchema);
    expect([...documented.map(([name]) => name)]).toEqual([...defined.keys()]);
    for (const [name, cells] of documented) expect(defined.get(name), name).toBe(cells[1]);
  });

  it("share Address and Organization, with the documented keys", () => {
    const keys = (type: string): string[] => {
      const cell = rows("Shared types").find(([name]) => name === type)![1][1]!;
      return [...cell.matchAll(/`([a-zA-Z]+)`/g)].map((m) => m[1]!);
    };
    expect([...fields(AddressSchema).keys()]).toEqual(keys("Address"));
    expect([...fields(OrganizationSchema).keys()]).toEqual(keys("Organization"));
  });
});
