# Security

## Reporting a problem

Use GitHub's private vulnerability reporting: the **Security** tab of this repository, then **Report a
vulnerability**. Please do not open a public issue for it. Only the latest version gets fixes.

What counts: any way in which a package's names, versions or file contents control your terminal, make
typesgone change a file, or make it run code from that package.

## What to know

- In a project with TypeScript 5 or 6 it loads that project's own copy from `node_modules`, so it runs that
  code, as `tsc` does. It runs nothing else from the project. Do not use it on a project whose `tsc` you would not run.
- It reads files that your `tsconfig.json` and its imports lead to. It writes nothing and uses no network.
- A suggested `npm install` line only ever holds a valid package name. The name itself comes from the package that is
  at fault, so check it before you install it.
- The report holds file names and pieces of your code. Look before you share it.
- Control characters and characters that change the text direction are printed as `\uXXXX`.
