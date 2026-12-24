# Contributing

The best bug report names a package, its version and a few lines of code, and says what `tsc` does with a wrong
property on the value in question.

```sh
npm ci --ignore-scripts
npm run lint
npm run check
npm test
npm run faults
```

- A change to what is reported needs a test that asks the real `tsc`. See `compareWithTsc` in `test/helper.js`.
- A new rule in the tests should come with a deliberate fault in `tools/faults.js`.
- typesgone never writes to the project and never uses the network.
- Text from a package or from the user's code goes through `escape` before it is printed.
- Dependencies: TypeScript and `@types/node`, nothing else at run time.
