import { expect, mock, test } from "bun:test";

// floon's own needs a floon to talk to.
mock.module("floon", () => ({ floon: {} }));
const { repositoryAt } = await import("./github");

test("repositories are known by any address git has for them", () => {
  for (const address of [
    "https://github.com/ada/shop.git",
    "https://github.com/ada/shop",
    "https://github.com/ada/shop/",
    "git@github.com:ada/shop.git",
    "ssh://git@github.com/ada/shop.git",
    "ssh://git@github.com:22/ada/shop",
  ]) {
    expect(repositoryAt(address)).toBe("ada/shop");
  }
  for (const address of ["https://gitlab.com/ada/shop", "/srv/git/shop.git", "https://github.com.evil/ada/shop"]) {
    expect(repositoryAt(address)).toBeUndefined();
  }
});
