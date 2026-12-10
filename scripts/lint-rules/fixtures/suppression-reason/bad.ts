/* bad */ // oxlint-disable-next-line no-console
console.log("a");
/* bad */ // eslint-disable-next-line no-console -- ok
console.log("b");
/* bad */ /* oxlint-disable no-console */
console.log("c");
