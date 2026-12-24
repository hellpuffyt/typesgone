import { parse } from "@handlebars/parser";

const tree = parse("Hello {{name}}");
tree.bodyy.push("nonsense");
