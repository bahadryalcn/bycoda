import path from "node:path";
import ts from "@typescript/typescript6";
import { scanSharedFocusClasses, sizedControls } from "./ui-drift-appearance.mjs";

const literal = (node) => {
  if (node && ts.isJsxExpression(node)) node = node.expression;
  return node && ts.isStringLiteralLike(node) ? node.text : null;
};
const attribute = (opening, name) =>
  opening.attributes.properties.find((item) => ts.isJsxAttribute(item) && item.name.text === name);
const openingOf = (node) =>
  !node
    ? null
    : ts.isJsxElement(node)
      ? node.openingElement
      : ts.isJsxSelfClosingElement(node)
        ? node
        : null;
const hasSpread = (opening) => opening.attributes.properties.some(ts.isJsxSpreadAttribute);

function expressionOf(node) {
  while (node && (ts.isParenthesizedExpression(node) || ts.isJsxExpression(node)))
    node = node.expression;
  return node;
}

function importBindings(file, tree) {
  const bindings = new Map();
  for (const statement of tree.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier))
      continue;
    const specifier = statement.moduleSpecifier.text;
    const source = specifier.startsWith(".")
      ? path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier))
      : specifier.replace(/^@\//, "src/");
    const clause = statement.importClause;
    if (!clause || clause.isTypeOnly) continue;
    if (clause.name)
      bindings.set(clause.name.text, {
        source,
        name: path.posix.basename(source, path.extname(source)),
      });
    if (clause.namedBindings && ts.isNamedImports(clause.namedBindings))
      for (const item of clause.namedBindings.elements)
        if (!item.isTypeOnly)
          bindings.set(item.name.text, { source, name: (item.propertyName ?? item.name).text });
  }
  return bindings;
}

const inSharedUi = (entry) => entry && /^src\/shared\/ui(?:\/|$)/.test(entry.source);
const sharedName = (imports, name) => {
  const entry = imports.get(name);
  return inSharedUi(entry) ? entry.name : null;
};

const classSlot = /^(?:className|[a-z]\w*ClassName)$/;
const additionalControls = new Set([
  "Badge",
  "ButtonGroup",
  "Chip",
  "Divider",
  "DropdownMenu",
  "EmptyState",
  "Field",
  "FieldGroup",
  "Group",
  "Heading",
  "InfoPopover",
  "Link",
  "ListRow",
  "Modal",
  "ModalActions",
  "NativeSelect",
  "PaneHeader",
  "PickerList",
  "PickerPopover",
  "Popover",
  "RadioGroup",
  "Row",
  "SearchInputGroup",
  "SectionLabel",
  "Sheet",
  "Stepper",
  "Surface",
  "Tabs",
  "Text",
  "Tooltip",
  "TreeRow",
]);

function localModuleMembers(node, imports, resolve, add, stylesheets, seen = new Set()) {
  node = expressionOf(node);
  if (!node) return;
  if (ts.isStringLiteralLike(node)) {
    for (const member of node.text.split(/\s+/).filter((part) => /^-?[A-Za-z_][\w-]*$/.test(part)))
      for (const stylesheet of stylesheets) add(stylesheet, member);
  } else if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
    const member = ts.isPropertyAccessExpression(node)
      ? node.name.text
      : literal(node.argumentExpression);
    const receiver = node.expression;
    const entry = ts.isIdentifier(receiver) && !resolve(receiver) && imports.get(receiver.text);
    if (member && entry && /^src\/(?:app|features)\/.*\.module\.css$/.test(entry.source))
      add(entry.source, member);
  } else if (ts.isIdentifier(node)) {
    const declaration = resolve(node);
    if (
      !declaration ||
      !ts.isVariableDeclaration(declaration) ||
      !(declaration.parent.flags & ts.NodeFlags.Const) ||
      seen.has(declaration)
    )
      return;
    seen.add(declaration);
    localModuleMembers(declaration.initializer, imports, resolve, add, stylesheets, seen);
  } else if (
    ts.isCallExpression(node) &&
    /^(?:cn|clsx|twMerge|twJoin)$/.test(node.expression.getText())
  ) {
    for (const argument of node.arguments)
      localModuleMembers(argument, imports, resolve, add, stylesheets, seen);
  } else if (ts.isConditionalExpression(node)) {
    localModuleMembers(node.whenTrue, imports, resolve, add, stylesheets, seen);
    localModuleMembers(node.whenFalse, imports, resolve, add, stylesheets, seen);
  } else if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
  ) {
    localModuleMembers(node.right, imports, resolve, add, stylesheets, seen);
  }
}

/** Index selectors from locally imported stylesheets that are assigned to shared UI slots. */
export function sharedModuleSlots(file, source, catalogNames, add) {
  if (!file.endsWith(".tsx") || !/\.css['"]/.test(source)) return;
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const imports = importBindings(file, tree);
  const stylesheets = tree.statements.flatMap((statement) => {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier))
      return [];
    const specifier = statement.moduleSpecifier.text;
    if (!specifier.startsWith(".") || !/(?<!\.module)\.css$/.test(specifier)) return [];
    return [path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier))];
  });
  const resolve = lexicalBindings(tree);
  const visit = (node) => {
    const opening = openingOf(node);
    if (opening && ts.isIdentifier(opening.tagName) && !resolve(opening.tagName)) {
      const name = sharedName(imports, opening.tagName.text);
      if (catalogNames.has(name) || additionalControls.has(name) || sizedControls.has(name))
        for (const prop of opening.attributes.properties)
          if (ts.isJsxAttribute(prop) && classSlot.test(prop.name.getText()))
            localModuleMembers(
              prop.initializer,
              imports,
              resolve,
              (stylesheet, member) => add(stylesheet, member, name),
              stylesheets,
            );
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
}

/** Resolve each local identifier to its binding without checking other files. */
function lexicalBindings(tree) {
  const scopes = new Map();
  function register(scope, name, declaration) {
    if (!scopes.has(scope)) scopes.set(scope, new Map());
    const bindings = scopes.get(scope);
    if (ts.isIdentifier(name))
      bindings.set(name.text, bindings.has(name.text) ? null : declaration);
    else
      for (const item of name.elements)
        if (ts.isBindingElement(item)) register(scope, item.name, item);
  }
  function visit(node, scope) {
    if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name)
      register(scope, node.name, node);
    if (
      ts.isFunctionLike(node) ||
      ts.isBlock(node) ||
      ts.isCatchClause(node) ||
      ts.isForStatement(node) ||
      ts.isForOfStatement(node) ||
      ts.isForInStatement(node) ||
      ts.isCaseBlock(node)
    )
      scope = node;
    if (ts.isVariableDeclaration(node) || ts.isParameter(node)) register(scope, node.name, node);
    ts.forEachChild(node, (child) => visit(child, scope));
  }
  visit(tree, tree);
  return (node) => {
    for (let parent = node.parent; parent; parent = parent.parent) {
      const bindings = scopes.get(parent);
      if (bindings?.has(node.text)) return bindings.get(node.text);
    }
    return null;
  };
}

function isCard(opening) {
  if (
    opening.tagName.getText() === "Surface" &&
    literal(attribute(opening, "variant")?.initializer) === "card"
  )
    return true;
  return opening.attributes.properties.some((item) => {
    const call = ts.isJsxSpreadAttribute(item) && item.expression;
    if (!call || !ts.isCallExpression(call) || call.expression.getText() !== "surfaceAttributes")
      return false;
    const options = call.arguments[0];
    return (
      options &&
      ts.isObjectLiteralExpression(options) &&
      options.properties.some(
        (property) =>
          ts.isPropertyAssignment(property) &&
          (property.name.getText() === "variant" || literal(property.name) === "variant") &&
          literal(property.initializer) === "card",
      )
    );
  });
}

const isSettingsGroup = (opening, source) =>
  opening.tagName.getText() === "Group" && /from\s+["'][^"']*shared\/ui\/settings["']/.test(source);

/** Compile-time text of a JSX child or attribute value: literal, plain template or `t("...")`. */
function staticText(node) {
  node = expressionOf(node);
  if (!node) return null;
  if (ts.isStringLiteralLike(node)) return node.text;
  if (
    ts.isCallExpression(node) &&
    node.expression.getText() === "t" &&
    node.arguments.length === 1 &&
    ts.isStringLiteralLike(node.arguments[0])
  )
    return node.arguments[0].text;
  return null;
}

const normalizedText = (text) =>
  text
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[\s.\u2026:]+$/u, "")
    .trim();

function boundValue(node, resolve) {
  node = expressionOf(node);
  if (!node) return null;
  if (ts.isIdentifier(node)) return resolve(node);
  if (ts.isPropertyAccessExpression(node) && !node.questionDotToken) {
    const receiver = boundValue(node.expression, resolve);
    if (receiver !== null) return `binding:${receiver.pos ?? receiver}:${node.name.text}`;
  }
  return null;
}

function textIdentity(node, resolve, normalize = normalizedText) {
  const text = node && ts.isJsxText(node) ? node.text : staticText(node);
  if (text !== null) {
    const label = normalize(text);
    return label ? `text:${label}` : null;
  }
  return boundValue(node, resolve);
}

function uncertainVisibility(opening, resolve) {
  if (
    hasSpread(opening) ||
    ["hidden", "truncate", "lineClamp", "iconOnly", "revealLabel"].some((name) => {
      const prop = attribute(opening, name);
      return prop && expressionOf(prop.initializer)?.kind !== ts.SyntaxKind.FalseKeyword;
    })
  )
    return true;
  const className = expressionOf(attribute(opening, "className")?.initializer);
  if (!className) return false;
  const classes = ts.isIdentifier(className)
    ? literal(resolve(className)?.initializer)
    : literal(className);
  return (
    classes === null ||
    /(?:^|[\s:])(?:hidden|invisible|sr-only|opacity-0|truncate|text-ellipsis|line-clamp-\S+)(?=\s|$)/.test(
      classes,
    )
  );
}

function visibleLabel(node, imports, resolve) {
  const opening = openingOf(node);
  if (opening && uncertainVisibility(opening, resolve)) return null;
  if (opening) {
    const tag = opening.tagName.getText();
    const shared = sharedName(imports, tag);
    if (["Checkbox", "Switch"].includes(shared))
      return textIdentity(attribute(opening, "label")?.initializer, resolve);
    if (ts.isJsxSelfClosingElement(node))
      return ["Button", "Link", "Text", "InlineTextAction"].includes(shared)
        ? textIdentity(attribute(opening, "children")?.initializer, resolve)
        : null;
  }
  const texts = [];
  for (const child of node.children) {
    if (
      (ts.isJsxText(child) && !child.text.trim()) ||
      (ts.isJsxExpression(child) && !child.expression)
    )
      continue;
    const childOpening = openingOf(child);
    if (childOpening) {
      const name = childOpening.tagName.getText();
      const shared = sharedName(imports, name);
      if (
        name === "svg" ||
        literal(attribute(childOpening, "aria-hidden")?.initializer) === "true" ||
        expressionOf(attribute(childOpening, "aria-hidden")?.initializer)?.kind ===
          ts.SyntaxKind.TrueKeyword ||
        imports.get(name)?.source.endsWith("/shared/ui/icons")
      )
        continue;
      if (
        ![
          "span",
          "strong",
          "em",
          "b",
          "i",
          "Text",
          "Button",
          "Link",
          "Checkbox",
          "Switch",
          "InlineTextAction",
        ].includes(shared ?? (!imports.has(name) && name))
      )
        return null;
      texts.push(visibleLabel(child, imports, resolve));
    } else if (ts.isJsxFragment(child)) texts.push(visibleLabel(child, imports, resolve));
    else texts.push(textIdentity(child, resolve));
  }
  if (texts.length === 1) return texts[0];
  return texts.length && texts.every((text) => typeof text === "string" && text.startsWith("text:"))
    ? `text:${normalizedText(texts.map((text) => text.slice(5)).join(" "))}`
    : null;
}

function sameLabel(left, right, resolve) {
  left = expressionOf(left);
  right = expressionOf(right);
  if (left && right && ts.isConditionalExpression(left) && ts.isConditionalExpression(right)) {
    const condition = boundValue(left.condition, resolve);
    return (
      condition !== null &&
      condition === boundValue(right.condition, resolve) &&
      sameLabel(left.whenTrue, right.whenTrue, resolve) &&
      sameLabel(left.whenFalse, right.whenFalse, resolve)
    );
  }
  const label = textIdentity(left, resolve);
  return label !== null && label === textIdentity(right, resolve);
}

function onlyTextChild(node) {
  if (!ts.isJsxElement(node)) return null;
  const children = node.children.filter((child) =>
    ts.isJsxText(child) ? child.text.trim() : !ts.isJsxExpression(child) || child.expression,
  );
  return children.length === 1 ? children[0] : null;
}

function accessibleLabel(node, opening, wrapped) {
  if (!wrapped) return attribute(opening, "aria-label")?.initializer;
  const child = onlyTextChild(node);
  const childOpening = child && openingOf(child);
  return childOpening && attribute(childOpening, "aria-label")?.initializer;
}

function tooltipRepeatsLabel(node, opening, imports, resolve) {
  const tag = opening.tagName.getText();
  const isTooltip = (sharedName(imports, tag) ?? (!imports.has(tag) && tag)) === "Tooltip";
  const [hint, when, extra] = isTooltip
    ? ["label", "when", ["details", "shortcut"]]
    : ["tooltip", "tooltipWhen", ["tooltipDetails", "shortcut", "disabledReason", "title"]];
  const hintProp = attribute(opening, hint);
  if (!hintProp || hasSpread(opening)) return null;
  if (literal(attribute(opening, when)?.initializer) === "overflow") return null;
  if (extra.some((name) => attribute(opening, name))) return null;
  const wanted = textIdentity(hintProp.initializer, resolve);
  const accessible = accessibleLabel(node, opening, isTooltip);
  const visibleChild = !uncertainVisibility(opening, resolve) && onlyTextChild(node);
  const repeatsVisible = wanted !== null && wanted === visibleLabel(node, imports, resolve);
  const target = isTooltip ? onlyTextChild(node) : node;
  const targetOpening = target && openingOf(target);
  const repeatsAria =
    accessible &&
    targetOpening &&
    !["iconOnly", "truncate", "lineClamp", "revealLabel"].some((prop) =>
      attribute(targetOpening, prop),
    ) &&
    sameLabel(hintProp.initializer, accessible, resolve);
  const conditionalLabel = visibleChild && sameLabel(hintProp.initializer, visibleChild, resolve);
  return repeatsVisible || repeatsAria || conditionalLabel ? hintProp : null;
}

function hoverOnly(className) {
  const strings = [];
  const collect = (node) => {
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    )
      strings.push(node.text);
    ts.forEachChild(node, collect);
  };
  collect(className);
  const tokens = strings
    .join(" ")
    .split(/\s+/)
    .map((text) => text.split(":"));
  const hidden = (utility) => tokens.some((parts) => parts.length === 1 && parts[0] === utility);
  const reveal = (utility, focus) =>
    tokens.some((parts) => {
      const value = parts.at(-1);
      const states = parts.slice(0, -1);
      const hover = states.some((state) => /^(?:group-hover(?:\/[^:]+)?|hover)$/.test(state));
      const keyboard = states.some((state) =>
        /^(?:focus-within|focus-visible|group-focus-within(?:\/[^:]+)?)$/.test(state),
      );
      return utility.test(value) && (focus ? keyboard && !hover : hover);
    });
  return [
    ["opacity-0", /^opacity-(?:[1-9]\d?|100)$/],
    ["invisible", /^visible$/],
  ].some(([hide, show]) => hidden(hide) && reveal(show, false) && !reveal(show, true));
}

/** Only known settings slots with the same label and description. */
function inlineHelpGuard(node, opening, name, imports, resolve, add) {
  if (!["Group", "Row", "Field"].includes(name) || hasSpread(opening)) return;
  const label = textIdentity(
    attribute(opening, name === "Group" ? "title" : "label")?.initializer,
    resolve,
  );
  if (!label) return;
  const description = attribute(opening, "description");
  if (description && textIdentity(description.initializer, resolve) === label)
    add("inline-help-text", description.getStart());
  if (!ts.isJsxElement(node)) return;
  for (const child of node.children) {
    if (!ts.isJsxElement(child)) continue;
    const help = child.openingElement;
    if (
      sharedName(imports, help.tagName.getText()) === "Text" &&
      ["muted", "secondary"].includes(literal(attribute(help, "tone")?.initializer)) &&
      visibleLabel(child, imports, resolve) === label
    )
      add("inline-help-text", help.getStart());
  }
}

const fieldNames = new Set([
  "Field",
  "TextField",
  "TextareaField",
  "NumberField",
  "PasswordField",
  "NativeSelect",
  "Select",
  "Checkbox",
  "RadioGroup",
  "Switch",
  "Input",
]);
const controlNames = new Set(["Button", "Row", "Checkbox", "InlineAction"]);
const rowNames = new Set(["ListRow", "Row", "TreeRow", "PickerRow"]);
const helpContainers = new Set(["Field", "FieldGroup", "form"]);
const reasonNames = new Set(["InlineMessage", "InlineError", "SettingsFeedback", "Alert", "Text"]);
const hintClass = /(?:^|[\s"'\x60.[])[\w-]+(?:-hint|Hint)(?![\w-])/;
const loadingGate =
  /^(?:(?:is)(?:Loading|Pending|Busy|Saving|Checking|Submitting)|loading|pending|busy|saving|checking|submitting)(?:[A-Z]\w*)?$/;
const emptyFieldGate = /^!(?:[\w.]+\.(?:trim\(\)(?:\.length)?|length))$/;

function obviousGate(node) {
  if (!node) return false;
  if (ts.isParenthesizedExpression(node)) return obviousGate(node.expression);
  if (
    ts.isBinaryExpression(node) &&
    [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.AmpersandAmpersandToken].includes(
      node.operatorToken.kind,
    )
  )
    return obviousGate(node.left) && obviousGate(node.right);
  const text = node.getText();
  const value = text.replace(/^!+/, "").split(".").at(-1);
  return (
    (!text.startsWith("!") && loadingGate.test(value)) ||
    (text.startsWith("!!") && loadingGate.test(value)) ||
    emptyFieldGate.test(text)
  );
}

function semanticName(opening, imports, resolve) {
  const tag = opening?.tagName;
  if (!tag || !ts.isIdentifier(tag) || resolve(tag)) return null;
  return sharedName(imports, tag.text) ?? (/^[a-z]/.test(tag.text) ? tag.text : null);
}

function neighbors(node) {
  if (!ts.isJsxElement(node.parent) && !ts.isJsxFragment(node.parent)) return [];
  const siblings = node.parent.children.filter((child) =>
    ts.isJsxText(child) ? child.text.trim() : !ts.isJsxExpression(child) || child.expression,
  );
  const index = siblings.indexOf(node);
  return [siblings[index - 1], siblings[index + 1]].filter(Boolean);
}

function gateReason(node, opening, imports, resolve) {
  if (attribute(opening, "aria-describedby")) return true;
  for (const sibling of neighbors(node)) {
    const candidate =
      ts.isJsxExpression(sibling) &&
      sibling.expression &&
      ts.isBinaryExpression(sibling.expression) &&
      sibling.expression.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
        ? expressionOf(sibling.expression.right)
        : sibling;
    const adjacent = openingOf(candidate);
    if (!adjacent || !reasonNames.has(semanticName(adjacent, imports, resolve))) continue;
    const disabled = expressionOf(attribute(opening, "disabled")?.initializer);
    const linked =
      candidate !== sibling &&
      boundValue(sibling.expression.left, resolve) !== null &&
      boundValue(sibling.expression.left, resolve) === boundValue(disabled, resolve);
    const shown =
      ["InlineError", "SettingsFeedback"].includes(semanticName(adjacent, imports, resolve)) &&
      candidate === sibling &&
      !attribute(adjacent, "hidden");
    if (
      linked ||
      shown ||
      /(?:reason|disabled)/i.test(attribute(adjacent, "id")?.initializer?.getText() ?? "")
    )
      return true;
  }
  for (let parent = node.parent; parent && !ts.isFunctionLike(parent); parent = parent.parent) {
    if (!ts.isJsxElement(parent)) continue;
    const group = parent.openingElement;
    const name = semanticName(group, imports, resolve);
    if (name === "ModalActions" && attribute(group, "reason")) return true;
    if (
      ["Row", "FieldGroup", "Group"].includes(name) &&
      (attribute(group, "disabledReason") || attribute(group, "aria-describedby"))
    )
      return true;
  }
  return false;
}

function gateProperty(opening, name, resolve) {
  const direct = attribute(opening, name);
  if (direct) return direct.initializer;
  for (const prop of opening.attributes.properties) {
    if (!ts.isJsxSpreadAttribute(prop)) continue;
    const value = expressionOf(prop.expression);
    const object = ts.isIdentifier(value) ? resolve(value)?.initializer : value;
    const property = objectValue(object, name);
    if (property) return property;
  }
  return null;
}

const isSocialGate = (entry, name) =>
  entry?.name === name && entry.source.endsWith("/social/ui/common/DisabledReason");

function gateReasons(node, imports, resolve, adapter) {
  const opening = openingOf(node);
  const reasons = [gateProperty(opening, adapter ? "reason" : "disabledReason", resolve)];
  for (const prop of opening.attributes.properties) {
    if (!ts.isJsxSpreadAttribute(prop)) continue;
    const call = expressionOf(prop.expression);
    if (
      !call ||
      !ts.isCallExpression(call) ||
      !ts.isIdentifier(call.expression) ||
      resolve(call.expression)
    )
      continue;
    const adapter = imports.get(call.expression.text);
    if (
      adapter?.name !== "gateProps" ||
      !adapter.source.endsWith("/social/ui/common/DisabledReason")
    )
      continue;
    const collect = (value) => {
      value = expressionOf(value);
      if (value && ts.isConditionalExpression(value)) {
        collect(value.whenTrue);
        collect(value.whenFalse);
      } else {
        const reason = objectValue(value, "disabledReason");
        if (reason) reasons.push(reason);
      }
    };
    collect(call.arguments[0]);
  }
  return reasons.filter(Boolean);
}

function labelBranches(node, resolve, conditions = new Map()) {
  node = expressionOf(node);
  if (node && ts.isConditionalExpression(node)) {
    const binding = boundValue(node.condition, resolve);
    return [node.whenTrue, node.whenFalse].flatMap((branch, index) => {
      if (binding === null) return labelBranches(branch, resolve, conditions);
      const positive = index === 0;
      if (conditions.has(binding) && conditions.get(binding) !== positive) return [];
      return labelBranches(branch, resolve, new Map([...conditions, [binding, positive]]));
    });
  }
  const label = textIdentity(node, resolve);
  return label === null ? [] : [{ label, conditions }];
}

function matchedGateLabel(reason, label, resolve) {
  if (sameLabel(reason, label, resolve)) return true;
  const branches = labelBranches(label, resolve);
  return labelBranches(reason, resolve).some((hint) =>
    branches.some((child) => {
      if (hint.label !== child.label) return false;
      const common = [...hint.conditions].filter(([binding]) => child.conditions.has(binding));
      return (
        common.length > 0 &&
        common.every(([binding, positive]) => child.conditions.get(binding) === positive)
      );
    }),
  );
}

function hasReason(value) {
  const node = expressionOf(value);
  return Boolean(
    node &&
    literal(node) !== "" &&
    node.kind !== ts.SyntaxKind.NullKeyword &&
    node.kind !== ts.SyntaxKind.FalseKeyword &&
    node.getText() !== "undefined",
  );
}

function rowHasBadge(node, name, imports, resolve) {
  const opening = openingOf(node);
  if (name === "Badge" && ["count", "icon"].some((prop) => attribute(opening, prop))) return false;
  const body = onlyTextChild(node) ?? attribute(opening, "children")?.initializer;
  const label = body && (ts.isJsxText(body) ? body.text.trim() : staticText(body));
  if (name === "Badge" && (!label || /^\d+[+%]?$/.test(label))) return false;
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (ts.isJsxAttribute(parent)) {
      const owner = semanticName(parent.parent.parent, imports, resolve);
      if (
        rowNames.has(owner) &&
        /^(?:action|aside|end|meta|trailing|right|description)$/.test(parent.name.getText())
      )
        return true;
      if (!rowNames.has(owner)) return false;
    }
    if (ts.isJsxElement(parent)) {
      const tag = semanticName(parent.openingElement, imports, resolve);
      if (rowNames.has(tag) || tag === "tr" || tag === "li") return true;
      if (
        ["Button", "ActionHost"].includes(tag) &&
        (attribute(parent.openingElement, "role") ||
          attribute(parent.openingElement, "className")
            ?.initializer?.getText()
            .match(/(?:row|item)/i))
      )
        return true;
      if (["form", "Field", "Modal", "Popover", "TagEditor"].includes(tag)) return false;
    }
  }
  return false;
}

function scanClassTokens(node, handle) {
  if (!node) return;
  if (
    ts.isStringLiteralLike(node) ||
    ts.isTemplateHead(node) ||
    ts.isTemplateMiddle(node) ||
    ts.isTemplateTail(node)
  ) {
    for (const token of node.text.split(/\s+/)) handle(token);
  }
  ts.forEachChild(node, (child) => scanClassTokens(child, handle));
}

// Progress text ("Saving…", "Setting up…"): a word ending in -ing, then an ellipsis.
const progressText = /\p{L}ing\b[^…]*…$/u;

/**
 * A shared Button that shows its pending state by hand: a `{busy ? t("Saving…") : t("Save")}`
 * label swap, or an icon child beside text while it can be `loading` (the spinner takes the
 * `startIcon` slot, and only plain-text children stay readable beside it).
 */
function manualPending(node, opening) {
  if (!ts.isJsxElement(node)) return false;
  const children = node.children.filter((child) => !ts.isJsxText(child) || child.text.trim());
  const swapsLabel = children.some((child) => {
    const value = ts.isJsxExpression(child) ? expressionOf(child.expression) : null;
    return (
      value &&
      ts.isConditionalExpression(value) &&
      [value.whenTrue, value.whenFalse].some((branch) =>
        progressText.test(staticText(branch) ?? ""),
      )
    );
  });
  const loading = attribute(opening, "loading");
  // Rows, tabs and media tiles keep a centered spinner over composite content.
  const composite =
    ["item", "tab"].includes(literal(attribute(opening, "variant")?.initializer)) ||
    literal(attribute(opening, "layout")?.initializer) === "media";
  const canLoad =
    loading &&
    expressionOf(loading.initializer)?.kind !== ts.SyntaxKind.FalseKeyword &&
    !attribute(opening, "iconOnly") &&
    !composite;
  const iconChild = canLoad && children.length > 1 && ts.isJsxSelfClosingElement(children[0]);
  return swapsLabel || Boolean(iconChild);
}

function auditView(node, opening, name, imports, resolve, add, file) {
  const disabled = attribute(opening, "disabled");
  const disabledValue = expressionOf(disabled?.initializer);
  if (
    controlNames.has(name) &&
    disabled &&
    disabledValue?.kind !== ts.SyntaxKind.FalseKeyword &&
    !obviousGate(disabledValue) &&
    !hasReason(gateProperty(opening, "disabledReason", resolve)) &&
    !gateReason(node, opening, imports, resolve)
  )
    add("disabled-without-reason", disabled.getStart());
  const adapter =
    ts.isIdentifier(opening.tagName) &&
    !resolve(opening.tagName) &&
    isSocialGate(imports.get(opening.tagName.text), "DisabledReason");
  if (controlNames.has(name) || adapter) {
    const label = onlyTextChild(node);
    if (
      label &&
      gateReasons(node, imports, resolve, adapter).some((reason) =>
        matchedGateLabel(reason, label, resolve),
      )
    )
      add("duplicate-feedback-channel", opening.getStart());
  }
  if (name === "Button" && manualPending(node, opening))
    add("button-manual-pending", opening.getStart());
  if (["Badge", "BadgeList"].includes(name) && rowHasBadge(node, name, imports, resolve))
    add("row-text-badge", opening.getStart());

  if (
    name === "div" &&
    attribute(opening, "aria-label") &&
    !attribute(opening, "role") &&
    !hasSpread(opening)
  )
    add("aria-label-without-role", opening.getStart());

  const className = attribute(opening, "className");
  if (className && /^src\/(?:app|features)\//.test(file)) {
    const findings = new Set();
    scanClassTokens(className.initializer, (token) => {
      if (/(?:^|:)!?\[--ui-[\w-]+:[^\]]+\]!?$/.test(token))
        findings.add("arbitrary-ui-token-override");
      if (
        file.startsWith("src/features/") &&
        /(?:^|:)!?-?(?:(?:ml|mr|pl|pr)-\S+|text-(?:left|right))!?$/.test(token)
      )
        findings.add("physical-direction-utility");
    });
    for (const rule of findings) add(rule, className.getStart());
  }

  if (
    !ts.isJsxElement(node) ||
    !["Text", "p"].includes(name) ||
    ["danger", "warning", "success", "error"].includes(
      literal(attribute(opening, "tone")?.initializer),
    ) ||
    attribute(opening, "role") ||
    attribute(opening, "aria-live")
  )
    return;
  const child = onlyTextChild(node);
  const copy = child && (ts.isJsxText(child) ? child.text.trim() : staticText(child));
  if (!copy) return;

  // A hint can be the final branch of a status expression immediately preceding a form.
  let location = node;
  while (
    ts.isConditionalExpression(location.parent) ||
    ts.isJsxExpression(location.parent) ||
    ts.isParenthesizedExpression(location.parent)
  )
    location = location.parent;
  const parent = ts.isJsxElement(location.parent) && location.parent.openingElement;
  const adjacent = neighbors(location).map(openingOf).filter(Boolean);
  const nextToField = adjacent.some(
    (item) =>
      fieldNames.has(semanticName(item, imports, resolve)) ||
      semanticName(item, imports, resolve) === "form",
  );
  const related = [parent, ...adjacent].filter(Boolean);
  if (
    related.some(
      (item) => semanticName(item, imports, resolve) === "InfoPopover" || attribute(item, "info"),
    )
  )
    return;
  const caption =
    name === "Text" &&
    (literal((attribute(opening, "size") ?? attribute(opening, "variant"))?.initializer) ===
      "caption" ||
      ["muted", "secondary"].includes(literal(attribute(opening, "tone")?.initializer)));
  const fieldHelp =
    nextToField || (parent && helpContainers.has(semanticName(parent, imports, resolve)));
  const optionalInstruction =
    /^(?:add|choose|copy|enter|find|look|open|paste|pick|select|use|you can)\b/i.test(copy);
  const repeatsField =
    parent &&
    copy &&
    textIdentity(child, resolve) === textIdentity(attribute(parent, "label")?.initializer, resolve);
  if (
    hintClass.test(className?.initializer?.getText() ?? "") ||
    (caption && fieldHelp && (optionalInstruction || repeatsField))
  )
    add("inline-help-text", opening.getStart());
}

const feedbackChannels = new Map([
  ["Alert", "banner"],
  ["FailureState", "banner"],
  ["InlineMessage", "inline"],
  ["InlineError", "inline"],
  ["Toast", "toast"],
]);

function renderContext(node) {
  let child = node;
  for (let parent = child.parent; parent; child = parent, parent = parent.parent) {
    if (ts.isJsxElement(parent)) {
      if (parent.openingElement === child || uncertainRenderParent(parent.openingElement))
        return child;
      continue;
    }
    if (
      ts.isJsxFragment(parent) ||
      ts.isParenthesizedExpression(parent) ||
      ts.isJsxExpression(parent)
    )
      continue;
    if (ts.isConditionalExpression(parent) || ts.isBinaryExpression(parent)) return child;
    return parent;
  }
  return child;
}

// A component can choose to hide or rearrange its children. Compare ordinary wrappers only.
function uncertainRenderParent(opening) {
  return (
    !/^[a-z]/.test(opening.tagName.getText()) ||
    hasSpread(opening) ||
    Boolean(attribute(opening, "hidden"))
  );
}

function footerReason(node, opening, imports, resolve) {
  const reason = attribute(opening, "disabledReason");
  if (!reason || hasSpread(opening)) return null;
  const exact = (prop) => textIdentity(prop?.initializer, resolve, (text) => text);
  const value = exact(reason);
  if (!value) return null;
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (ts.isJsxFragment(parent)) continue;
    if (!ts.isJsxElement(parent)) return null;
    const footer = parent.openingElement;
    if (sharedName(imports, footer.tagName.getText()) === "ModalActions")
      return !hasSpread(footer) && value === exact(attribute(footer, "reason")) ? reason : null;
    if (uncertainRenderParent(footer)) return null;
  }
  return null;
}

function feedbackMessage(node, opening, name) {
  const message =
    name === "FailureState"
      ? (attribute(opening, "descriptionText") ?? attribute(opening, "description"))
      : attribute(opening, "message");
  if (message) return [message.initializer, message];
  if (ts.isJsxElement(node)) {
    const children = node.children.filter(
      (child) =>
        (ts.isJsxExpression(child) && child.expression) ||
        (!ts.isJsxExpression(child) && (!ts.isJsxText(child) || child.text.trim())),
    );
    if (children.length === 1) return [children[0], children[0]];
  }
  return [];
}

function objectValue(node, name) {
  if (!node || !ts.isObjectLiteralExpression(node) || node.properties.some(ts.isSpreadAssignment))
    return null;
  const prop = node.properties.find(
    (item) =>
      (ts.isPropertyAssignment(item) || ts.isShorthandPropertyAssignment(item)) &&
      (literal(item.name) ?? item.name.getText()) === name,
  );
  return prop && (ts.isShorthandPropertyAssignment(prop) ? prop.name : prop.initializer);
}

function conditionAtom(node, resolve) {
  node = expressionOf(node);
  if (!node) return null;
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
    const inner = conditionAtom(node.operand, resolve);
    return inner ? { key: inner.key, positive: !inner.positive } : null;
  }
  if (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "Boolean" &&
    node.arguments.length === 1
  )
    return conditionAtom(node.arguments[0], resolve);
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    const eq =
      op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsToken;
    const neq =
      op === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
      op === ts.SyntaxKind.ExclamationEqualsToken;
    if (eq || neq) {
      const left = expressionOf(node.left);
      const right = expressionOf(node.right);
      const checkBool = (expr, boolNode) => {
        if (boolNode?.kind === ts.SyntaxKind.TrueKeyword) {
          const inner = conditionAtom(expr, resolve);
          return inner ? { key: inner.key, positive: eq ? inner.positive : !inner.positive } : null;
        }
        if (boolNode?.kind === ts.SyntaxKind.FalseKeyword) {
          const inner = conditionAtom(expr, resolve);
          return inner ? { key: inner.key, positive: eq ? !inner.positive : inner.positive } : null;
        }
        return null;
      };
      const boolMatch = checkBool(left, right) ?? checkBool(right, left);
      if (boolMatch) return boolMatch;
      const checkLiteral = (expr, valueNode) => {
        const key = boundValue(expr, resolve);
        if (key === null) return null;
        const id = typeof key === "string" ? key : `decl:${key.pos}`;
        const text = valueNode && literal(valueNode);
        if (text !== null) return { key: `${id}===${text}`, positive: eq };
        if (valueNode && ts.isNumericLiteral(valueNode) && valueNode.text === "0")
          return { key: id, positive: !eq };
        const other = valueNode && boundValue(valueNode, resolve);
        if (other !== null) {
          const otherId = typeof other === "string" ? other : `decl:${other.pos}`;
          return { key: `${id}===${otherId}`, positive: eq };
        }
        return null;
      };
      return checkLiteral(left, right) ?? checkLiteral(right, left);
    }
    if (
      op === ts.SyntaxKind.GreaterThanToken &&
      ts.isNumericLiteral(expressionOf(node.right)) &&
      expressionOf(node.right).text === "0"
    ) {
      const key = boundValue(node.left, resolve);
      if (key !== null) {
        const id = typeof key === "string" ? key : `decl:${key.pos}`;
        return { key: id, positive: true };
      }
    }
  }
  const value = boundValue(node, resolve);
  if (value === null) return null;
  return { key: typeof value === "string" ? value : `decl:${value.pos}`, positive: true };
}

function collectGuardTerms(node, positive, resolve, out) {
  node = expressionOf(node);
  if (!node) return;
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
    collectGuardTerms(node.operand, !positive, resolve, out);
    return;
  }
  if (ts.isBinaryExpression(node)) {
    if (positive && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
      collectGuardTerms(node.left, true, resolve, out);
      collectGuardTerms(node.right, true, resolve, out);
      return;
    }
    if (!positive && node.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
      collectGuardTerms(node.left, false, resolve, out);
      collectGuardTerms(node.right, false, resolve, out);
      return;
    }
  }
  const atom = conditionAtom(node, resolve);
  if (atom) out.set(atom.key, positive ? atom.positive : !atom.positive);
}

function guardConditions(node, stopAt, resolve) {
  const out = new Map();
  for (let child = node, parent = node.parent; parent && parent !== stopAt;) {
    if (ts.isConditionalExpression(parent)) {
      if (parent.whenTrue === child) collectGuardTerms(parent.condition, true, resolve, out);
      else if (parent.whenFalse === child) collectGuardTerms(parent.condition, false, resolve, out);
    } else if (ts.isBinaryExpression(parent) && parent.right === child) {
      if (parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
        collectGuardTerms(parent.left, true, resolve, out);
      else if (parent.operatorToken.kind === ts.SyntaxKind.BarBarToken)
        collectGuardTerms(parent.left, false, resolve, out);
    }
    child = parent;
    parent = parent.parent;
  }
  return out;
}

function mutuallyExclusive(left, right) {
  for (const [key, value] of left) {
    if (right.has(key) && right.get(key) !== value) return true;
    if (value === true) {
      const split = key.indexOf("===");
      if (split !== -1) {
        const prefix = key.slice(0, split + 3);
        for (const [otherKey, otherValue] of right) {
          if (otherValue === true && otherKey !== key && otherKey.startsWith(prefix)) return true;
        }
      }
    }
  }
  return false;
}

function collectBusyKeys(node, resolve, out = new Set()) {
  node = expressionOf(node);
  if (!node) return out;
  if (
    ts.isBinaryExpression(node) &&
    (node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
      node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
  ) {
    collectBusyKeys(node.left, resolve, out);
    collectBusyKeys(node.right, resolve, out);
    return out;
  }
  const atom = conditionAtom(node, resolve);
  if (atom?.positive) out.add(atom.key);
  return out;
}

function hasSpinnerJsx(node, imports, resolve) {
  let found = false;
  const walk = (item) => {
    if (found || !item) return;
    const opening = openingOf(item);
    if (
      opening &&
      ts.isIdentifier(opening.tagName) &&
      !resolve(opening.tagName) &&
      sharedName(imports, opening.tagName.text) === "Spinner"
    ) {
      found = true;
      return;
    }
    ts.forEachChild(item, walk);
  };
  walk(node);
  return found;
}

function passiveBusyIndicator(node, opening, name, imports, resolve) {
  if (hasSpread(opening) || attribute(opening, "hidden")) return null;
  let busyAttr = null;
  let matchByTextOnly = false;
  if (name === "StatusBadge") {
    if (literal(attribute(opening, "status")?.initializer) !== "running") return null;
  } else if (name === "StatusText") {
    if (literal(attribute(opening, "tone")?.initializer) !== "running") return null;
  } else if (name === "LoadingText") {
    // Always a running/pending indicator.
  } else if (name === "SettingsFeedback") {
    if (literal(attribute(opening, "state")?.initializer) !== "loading") return null;
  } else if (name === "LiveText") {
    if (uncertainVisibility(opening, resolve)) return null;
    const textProp = attribute(opening, "text")?.initializer;
    const label = textIdentity(textProp, resolve);
    if (!label) return null;
    return { node, diagnostic: opening, label, busyKeys: new Set(), matchByTextOnly: true };
  } else if (name === "Badge") {
    const ariaBusy = attribute(opening, "aria-busy")?.initializer;
    const icon = attribute(opening, "icon")?.initializer;
    const hasBusyAttr =
      ariaBusy &&
      expressionOf(ariaBusy)?.kind !== ts.SyntaxKind.FalseKeyword &&
      expressionOf(ariaBusy)?.getText() !== "undefined";
    const hasSpinner = Boolean(icon && hasSpinnerJsx(icon, imports, resolve));
    if (!hasBusyAttr && !hasSpinner) matchByTextOnly = true;
    busyAttr = ariaBusy ?? null;
  } else {
    return null;
  }
  const label = visibleLabel(node, imports, resolve) ?? textIdentity(onlyTextChild(node), resolve);
  if (matchByTextOnly && !label) return null;
  return {
    node,
    diagnostic: opening,
    label,
    busyKeys: busyAttr ? collectBusyKeys(busyAttr, resolve) : new Set(),
    matchByTextOnly,
  };
}

const overlaySurfaces = new Set(["Modal", "Sheet", "Popover", "Tooltip", "TabPanel"]);

function pendingSurfaceOf(node, imports, resolve) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    const opening = openingOf(parent);
    if (
      opening &&
      ts.isIdentifier(opening.tagName) &&
      !resolve(opening.tagName) &&
      overlaySurfaces.has(sharedName(imports, opening.tagName.text))
    )
      return parent;
    if (ts.isReturnStatement(parent) || ts.isFunctionLike(parent)) return parent;
  }
  return node.getSourceFile();
}

function loadingExpressionKey(node) {
  node = expressionOf(node);
  if (!node || node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword)
    return null;
  return node.getText().replace(/\s+/g, "");
}

function buttonHasSpinnerChild(node, imports, resolve) {
  if (!ts.isJsxElement(node)) return false;
  return node.children.some((child) => hasSpinnerJsx(child, imports, resolve));
}

/**
 * Unconditional passive running badges returned by a local helper function (for example
 * `const { badge } = bykitReadinessView(...)`). Branches that only handle initial-load states
 * (such as `state === "loading"`) or already gate the badge with a nullable ternary
 * (`hasButton ? null : <StatusBadge status="running">`) are skipped.
 */
function helperRunningIndicators(helperDecl, propertyName, imports, resolve) {
  const results = [];
  if (!helperDecl || !ts.isFunctionLike(helperDecl) || !helperDecl.body) return results;
  const extract = (expr, ifCondText) => {
    expr = expressionOf(expr);
    if (!expr) return;
    const opening = openingOf(expr);
    if (!opening || !ts.isIdentifier(opening.tagName) || resolve(opening.tagName)) return;
    const name = sharedName(imports, opening.tagName.text);
    const hit = passiveBusyIndicator(expr, opening, name, imports, resolve);
    if (hit && !hit.matchByTextOnly) results.push({ ...hit, ifCondText });
  };
  const visit = (node, ifCondText = "") => {
    if (node !== helperDecl && ts.isFunctionLike(node)) return;
    if (ts.isIfStatement(node)) {
      const cond = node.expression.getText();
      const next = ifCondText ? `${ifCondText} && ${cond}` : cond;
      visit(node.thenStatement, next);
      if (node.elseStatement) visit(node.elseStatement, ifCondText);
      return;
    }
    if (ts.isReturnStatement(node) && node.expression) {
      // Skip initial-load state checks (`readiness.state === "loading"`) that run before action buttons exist.
      if (/\bstate\s*===\s*["']loading["']/.test(ifCondText)) return;
      const value = expressionOf(node.expression);
      if (propertyName) {
        const prop = objectValue(value, propertyName);
        if (prop) extract(prop, ifCondText);
      } else {
        extract(value, ifCondText);
      }
    }
    ts.forEachChild(node, (child) => visit(child, ifCondText));
  };
  visit(helperDecl.body);
  return results;
}

function resolveExpressionIndicators(expr, imports, resolve) {
  expr = expressionOf(expr);
  if (!expr || !ts.isIdentifier(expr)) return [];
  const decl = resolve(expr);
  if (!decl) return [];
  if (ts.isBindingElement(decl) && ts.isObjectBindingPattern(decl.parent)) {
    const varDecl = decl.parent.parent;
    if (!ts.isVariableDeclaration(varDecl)) return [];
    const call = expressionOf(varDecl.initializer);
    if (!call || !ts.isCallExpression(call) || !ts.isIdentifier(call.expression)) return [];
    const helper = resolve(call.expression);
    const propName = (decl.propertyName ?? decl.name).getText();
    return helperRunningIndicators(helper, propName, imports, resolve);
  }
  if (ts.isVariableDeclaration(decl) && decl.initializer) {
    const init = expressionOf(decl.initializer);
    if (init && ts.isCallExpression(init) && ts.isIdentifier(init.expression)) {
      return helperRunningIndicators(resolve(init.expression), null, imports, resolve);
    }
  }
  return [];
}

function duplicatePendingGuard(tree, imports, resolve, add) {
  const surfaces = new Map();
  const bucket = (surface) => {
    if (!surfaces.has(surface)) surfaces.set(surface, { buttons: [], indicators: [] });
    return surfaces.get(surface);
  };
  const reported = new Set();

  const visit = (node) => {
    const opening = openingOf(node);
    if (
      opening &&
      !hasSpread(opening) &&
      ts.isIdentifier(opening.tagName) &&
      !resolve(opening.tagName)
    ) {
      const name = sharedName(imports, opening.tagName.text);
      const surface = pendingSurfaceOf(node, imports, resolve);
      if (name === "Button" || name === "InlineAction") {
        const loadingAttr = attribute(opening, "loading");
        const loadingExpr = expressionOf(loadingAttr?.initializer);
        if (loadingAttr && loadingExpr?.kind !== ts.SyntaxKind.FalseKeyword) {
          // A loading Button/InlineAction already renders its own spinner; never nest a Spinner child.
          if (buttonHasSpinnerChild(node, imports, resolve)) {
            const pos = opening.getStart(tree);
            if (!reported.has(pos)) {
              reported.add(pos);
              add("duplicate-feedback-channel", pos);
            }
          }
          const loadingLabel = textIdentity(
            attribute(opening, "loadingLabel")?.initializer,
            resolve,
          );
          const loadingConds = new Map();
          if (loadingExpr) collectGuardTerms(loadingExpr, true, resolve, loadingConds);
          bucket(surface).buttons.push({
            node,
            opening,
            loadingLabel,
            loadingExprKey: loadingExpressionKey(loadingExpr),
            loadingKeys: loadingExpr ? collectBusyKeys(loadingExpr, resolve) : new Set(),
            loadingConds,
            conds: guardConditions(node, surface, resolve),
          });
        }
      } else {
        const hit = passiveBusyIndicator(node, opening, name, imports, resolve);
        if (hit) {
          const conds = guardConditions(node, surface, resolve);
          bucket(surface).indicators.push({
            ...hit,
            name,
            conds,
            fromHelper: false,
          });
        }
      }
    } else if (ts.isJsxExpression(node) && node.expression && ts.isIdentifier(node.expression)) {
      const helperHits = resolveExpressionIndicators(node.expression, imports, resolve);
      if (helperHits.length) {
        const surface = pendingSurfaceOf(node, imports, resolve);
        const conds = guardConditions(node, surface, resolve);
        for (const hit of helperHits) {
          bucket(surface).indicators.push({
            ...hit,
            name: "StatusBadge",
            diagnostic: node,
            conds,
            fromHelper: true,
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);

  for (const { buttons, indicators } of surfaces.values()) {
    // 1. Two non-exclusive buttons in the same surface spinning on the exact same loading expression.
    for (let i = 0; i < buttons.length; i++) {
      const first = buttons[i];
      if (!first.loadingExprKey) continue;
      for (let j = i + 1; j < buttons.length; j++) {
        const second = buttons[j];
        if (first.loadingExprKey !== second.loadingExprKey) continue;
        if (
          mutuallyExclusive(first.conds, second.conds) ||
          mutuallyExclusive(first.loadingConds, second.loadingConds)
        )
          continue;
        const pos = second.opening.getStart(tree);
        if (!reported.has(pos)) {
          reported.add(pos);
          add("duplicate-feedback-channel", pos);
        }
      }
    }
    if (!buttons.length || !indicators.length) continue;
    // 2. Passive running indicator duplicating an active loading Button in the same surface.
    for (const indicator of indicators) {
      const pos = indicator.diagnostic.getStart(tree);
      if (reported.has(pos)) continue;
      for (const button of buttons) {
        if (
          mutuallyExclusive(indicator.conds, button.conds) ||
          mutuallyExclusive(indicator.conds, button.loadingConds)
        )
          continue;
        const sharedBusy =
          !indicator.fromHelper &&
          !indicator.matchByTextOnly &&
          [...button.loadingKeys].some(
            (key) => indicator.conds.get(key) === true || indicator.busyKeys.has(key),
          );
        const sameText =
          indicator.label !== null &&
          button.loadingLabel !== null &&
          indicator.label === button.loadingLabel &&
          // Generic "Loading…" only collides when both share the same busy flag or live in a helper badge.
          (indicator.label !== "text:loading" || sharedBusy || indicator.fromHelper);
        if (sameText || sharedBusy) {
          reported.add(pos);
          add("duplicate-feedback-channel", pos);
          break;
        }
      }
    }
  }
}

function duplicateFeedbackGuard(tree, imports, resolve, add) {
  duplicatePendingGuard(tree, imports, resolve, add);
  const rendered = new Map();
  const stateSinks = new Map();
  const calls = [];
  const record = (groups, context, channel, value, diagnostic) => {
    if (!groups.has(context)) groups.set(context, new Map());
    const messages = groups.get(context);
    const previous = messages.get(value);
    if (!previous) messages.set(value, { channel, reported: false });
    else if (previous.channel !== channel && !previous.reported) {
      previous.reported = true;
      add("duplicate-feedback-channel", diagnostic.getStart(tree));
    }
  };
  const visit = (node) => {
    const opening = openingOf(node);
    if (opening && !hasSpread(opening)) {
      const name =
        ts.isIdentifier(opening.tagName) && !resolve(opening.tagName)
          ? sharedName(imports, opening.tagName.text)
          : null;
      const channel = feedbackChannels.get(name);
      if (name === "Button") {
        const reason = footerReason(node, opening, imports, resolve);
        if (reason) add("duplicate-feedback-channel", reason.getStart(tree));
      }
      if (channel && !attribute(opening, "hidden")) {
        const [message, diagnostic] = feedbackMessage(node, opening, name);
        const value = boundValue(message, resolve);
        if (value) {
          record(rendered, renderContext(node), channel, value, diagnostic);
          if (
            channel !== "toast" &&
            value.kind === ts.SyntaxKind.BindingElement &&
            ts.isArrayBindingPattern(value.parent) &&
            value.parent.elements[0] === value
          ) {
            const [state, setter] = value.parent.elements;
            const hook = state.parent.parent.initializer;
            const callee = hook && ts.isCallExpression(hook) && hook.expression;
            const imported = callee && ts.isIdentifier(callee) && imports.get(callee.text);
            if (
              imported?.source === "react" &&
              imported.name === "useState" &&
              !resolve(callee) &&
              setter &&
              ts.isBindingElement(setter)
            )
              stateSinks.set(setter, channel);
          }
        }
      }
    }
    if (
      ts.isCallExpression(node) &&
      ts.isExpressionStatement(node.parent) &&
      ts.isBlock(node.parent.parent)
    )
      calls.push(node);
    ts.forEachChild(node, visit);
  };
  visit(tree);

  const operations = new Map();
  const runStarts = new Map();
  for (const call of calls) {
    const callee = call.expression;
    let channel;
    let message;
    if (ts.isIdentifier(callee)) {
      channel = stateSinks.get(resolve(callee));
      message = call.arguments[0];
    } else if (
      ts.isPropertyAccessExpression(callee) &&
      callee.name.text === "show" &&
      ts.isIdentifier(callee.expression)
    ) {
      const receiver = callee.expression;
      const local = resolve(receiver);
      const hook = local?.initializer;
      const entry = !local
        ? imports.get(receiver.text)
        : hook &&
          ts.isCallExpression(hook) &&
          ts.isIdentifier(hook.expression) &&
          !resolve(hook.expression) &&
          imports.get(hook.expression.text);
      if (inSharedUi(entry) && entry.name === (local ? "useToast" : "toast")) {
        channel = "toast";
        message = objectValue(call.arguments[0], "message");
      }
    }
    const value = boundValue(message, resolve);
    // Equal translation keys alone cannot identify the operation.
    if (channel && value) {
      const statement = call.parent;
      const statements = statement.parent.statements;
      const preceding = statements[statements.indexOf(statement) - 1];
      const start = runStarts.get(preceding) ?? statement;
      runStarts.set(statement, start);
      record(operations, start, channel, value, message);
    }
  }
}

/** Narrow JSX-only guards, routed through scanFile's existing suppression and ratchet. */
function invalidSegmentOptions(node, resolve, seen = new Set()) {
  node = expressionOf(node);
  if (!node || seen.has(node)) return false;
  seen.add(node);
  if (ts.isArrayLiteralExpression(node))
    return node.elements.length > 4 || node.elements.some(ts.isSpreadElement);
  if (ts.isIdentifier(node)) {
    const declaration = resolve(node);
    return declaration && ts.isVariableDeclaration(declaration)
      ? invalidSegmentOptions(declaration.initializer, resolve, seen)
      : false;
  }
  if (ts.isConditionalExpression(node))
    return [node.whenTrue, node.whenFalse].some((branch) =>
      invalidSegmentOptions(branch, resolve, seen),
    );
  if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node))
    return invalidSegmentOptions(node.expression, resolve, seen);
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return false;
  return (
    ["map", "flatMap"].includes(node.expression.name.text) ||
    invalidSegmentOptions(node.expression.expression, resolve, seen)
  );
}

function errorViewOf(node) {
  let jsxRoot;
  for (let parent = node; parent; parent = parent.parent) {
    if (ts.isFunctionLike(parent)) return parent;
    if (openingOf(parent) || ts.isJsxFragment(parent)) jsxRoot = parent;
  }
  return jsxRoot;
}

function errorWord(name) {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .replace(/[_$]/g, " ");
  return /\b(?:err|error|failure|reason)\b/i.test(words);
}

function containsErrorReference(node) {
  if (ts.isIdentifier(node) && errorWord(node.text)) return true;
  if (
    ts.isElementAccessExpression(node) &&
    ts.isStringLiteralLike(node.argumentExpression) &&
    errorWord(node.argumentExpression.text)
  )
    return true;
  return Boolean(ts.forEachChild(node, containsErrorReference));
}

const errorExpressionPrinter = ts.createPrinter({ removeComments: true });

function auditErrorPresentation(tree, imports, resolve, add) {
  const nameOf = (node) => {
    if (!ts.isIdentifier(node) || resolve(node)) return null;
    const entry = imports.get(node.text);
    if (!entry) return node.text;
    return inSharedUi(entry) || /\/(?:TranscriptNotice|lib\/text\/truncate)$/.test(entry.source)
      ? entry.name
      : null;
  };
  const expressionKey = (node) => {
    const expression = expressionOf(node);
    return expression && errorExpressionPrinter.printNode(ts.EmitHint.Expression, expression, tree);
  };
  const headlines = new Map();
  const details = [];
  const hasDetails = (node) => {
    const opening = openingOf(node);
    if (opening && nameOf(opening.tagName) === "ErrorDetails") return true;
    return Boolean(ts.forEachChild(node, hasDetails));
  };
  const visit = (node) => {
    if (ts.isCallExpression(node) && node.arguments.length) {
      const name = nameOf(node.expression);
      const argument = node.arguments[0];
      if (name === "truncateGraphemes" && containsErrorReference(argument))
        add("manual-error-truncation", node.getStart(tree));
      if (name === "errorHeadline") {
        const view = errorViewOf(node);
        if (view) {
          if (!headlines.has(view)) headlines.set(view, new Set());
          headlines.get(view).add(expressionKey(argument));
        }
      }
    }
    const opening = openingOf(node);
    if (opening) {
      const name = nameOf(opening.tagName);
      if (name === "ErrorDetails") details.push(opening);
      const isErrorSurface =
        (name === "Alert" && literal(attribute(opening, "tone")?.initializer) === "danger") ||
        ((name === "NoticeCard" || name === "TranscriptNotice") &&
          literal(attribute(opening, "kind")?.initializer) === "error");
      if (isErrorSurface && opening.attributes.properties.some(hasDetails))
        add("manual-error-surface", opening.getStart(tree));
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  for (const opening of details) {
    const detail = expressionKey(attribute(opening, "detail")?.initializer);
    if (
      detail &&
      (detail === expressionKey(attribute(opening, "title")?.initializer) ||
        headlines.get(errorViewOf(opening))?.has(detail))
    )
      add("redundant-error-details", opening.getStart(tree));
  }
}

export function scanViewGuards(file, source, add) {
  const product = /^src\/(?:app|features)\//.test(file);
  const jsx = file.endsWith(".tsx");
  // Avoid parsing files without candidates. The AST excludes comments and string examples.
  const errorPresentation = product && /\b(?:ErrorDetails|truncateGraphemes)\b/.test(source);
  const viewGuard =
    jsx &&
    (product || file.startsWith("src/shared/")) &&
    /card|opacity-0|invisible|Group|(?:t|T)ooltip|description|muted|secondary|className|aria-label|role|disabled|Badge|caption|title|ModalActions|InlineMessage|InlineError|Alert|FailureState|Toast|Segmented|loading|(?:focus|outline)[-:]/.test(
      source,
    );
  if (!errorPresentation && !viewGuard) return;
  const kind = jsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const imports = importBindings(file, tree);
  const resolve = lexicalBindings(tree);
  if (errorPresentation) auditErrorPresentation(tree, imports, resolve, add);
  if (!viewGuard) return;
  duplicateFeedbackGuard(tree, imports, resolve, add);
  const visit = (node, cards = 0, groups = 0) => {
    if (ts.isFunctionLike(node)) cards = groups = 0;
    const opening = openingOf(node);
    if (opening) {
      const card = isCard(opening);
      const group = isSettingsGroup(opening, source);
      if (card && cards > 0) add("nested-card", opening.getStart(tree));
      // A settings Group is already a framed card: no card or Group inside it, no Group in a card.
      else if ((card && groups > 0) || (group && cards + groups > 0))
        add("nested-surface", opening.getStart(tree));
      if (card) cards++;
      if (group) groups++;
      const name = sharedName(imports, opening.tagName.getText());
      const options =
        (name === "SegmentedControl" || name === "Segmented") && attribute(opening, "options");
      if (
        options &&
        !resolve(opening.tagName) &&
        invalidSegmentOptions(options.initializer, resolve)
      )
        add("segmented-options", opening.getStart(tree));
      inlineHelpGuard(node, opening, name, imports, resolve, add);
      if (/^src\/(?:app|features)\//.test(file)) {
        const semantic = semanticName(opening, imports, resolve);
        auditView(node, opening, semantic, imports, resolve, add, file);
        if (
          /^[A-Z]/.test(opening.tagName.getText()) &&
          (semantic ?? opening.tagName.getText()) !== "Alert" &&
          literal(attribute(opening, "role")?.initializer) === "status"
        )
          add("role-status-banner", opening.getStart(tree));
        const title = attribute(opening, "title");
        if (semantic === "TreeRow" && title && literal(title.initializer) !== "")
          add("native-title", title.getStart(tree));
      }
      const hint = tooltipRepeatsLabel(node, opening, imports, resolve);
      if (hint) add("tooltip-repeats-label", hint.getStart(tree));
      if (
        /^src\/(?:app|features)\//.test(file) &&
        (sizedControls.has(name) || additionalControls.has(name)) &&
        ts.isIdentifier(opening.tagName) &&
        !resolve(opening.tagName)
      )
        for (const prop of opening.attributes.properties)
          if (ts.isJsxAttribute(prop) && classSlot.test(prop.name.getText()))
            scanSharedFocusClasses(prop.getText(tree), prop.getStart(tree), add);
      if (/^src\/(?:features|shared)\//.test(file)) {
        const className = attribute(opening, "className");
        if (className?.initializer && hoverOnly(className.initializer))
          add("hover-only-reveal", className.getStart(tree));
      }
    }
    ts.forEachChild(node, (child) => visit(child, cards, groups));
  };
  visit(tree);
}

/* ---------- CSS selector guards (feature and app CSS) ---------- */

/*
 * Shared component internals that feature CSS must not select. Derived from the global
 * (non-module) classes and data hooks that src/shared/ui and src/styles define or set:
 *   Modal.tsx / Sheet.tsx / Popover.tsx   .modal, .modal-panel, .modal-backdrop, .sheet,
 *                                         .popover, .popover-open|backdrop|solid
 *   shared/ui/settings/settings.css       the settings-group / settings-row family (exact names, so a
 *                                         feature's own settings-* class is not caught)
 *   Tabs.tsx                              tab-motion|opening|closing and role=tablist|tab
 *   Button / PaneHeader / ActionHost      data-slot, data-button-*, data-pane-header-*, data-action-host
 *   arc components                        .bycoda-arc-* (the bare .bycoda-arc root is an allowed scope)
 * Change the shared component (a prop, a slot, a variant) instead of reaching into it.
 */
const sharedClasses = [
  "modal",
  "modal-panel",
  "modal-backdrop",
  "sheet",
  "popover",
  "popover-open",
  "popover-backdrop",
  "popover-solid",
  "settings",
  "settings-advanced",
  "settings-advanced-toggle",
  "settings-dependency",
  "settings-feedback",
  "settings-group",
  "settings-group-action",
  "settings-group-content",
  "settings-group-feedback",
  "settings-group-heading",
  "settings-group-title",
  "settings-help-text",
  "settings-hint",
  "settings-row",
  "settings-row-control",
  "settings-row-feedback",
  "settings-row-label",
  "settings-row-title",
  "settings-scope",
  "settings-subheading",
  "settings-title-line",
  "settings-topics",
  "tab-motion",
  "tab-opening",
  "tab-closing",
];
const sharedInternalSelector = new RegExp(
  String.raw`\.(?:${sharedClasses.join("|")})(?![\w-])|\.bycoda-arc-[\w-]+` +
    String.raw`|\[\s*data-(?:slot|button-[\w-]+|pane-header[\w-]*|action-host|fbg-item)\b` +
    String.raw`|\[\s*role\s*=\s*["']?(?:tablist|tab)["']?\s*\]`,
);

/** Rules a CSS selector prelude breaks (one entry per rule). */
export function cssSelectorRules(selector) {
  const found = [];
  if (sharedInternalSelector.test(selector)) found.push("shared-internal-selector");
  // .x.x doubles the specificity to win a cascade fight: fix the order or the owner instead.
  if (/(\.-?[\w-]+)\1(?![\w-])/.test(selector)) found.push("specificity-doubling");
  return found;
}

/** A global selector or an attribute value with the same spelling is not a module member. */
export function selectsSharedModuleSlot(selectors, members) {
  const components = new Set();
  if (!members?.size) return components;
  for (const selector of selectors) {
    if (selector.startsWith("@")) continue;
    const local = selector
      .replace(/:global\((?:[^()]|\([^()]*\))*\)/g, "")
      .replace(/\[[^\]]*\]/g, "")
      .replace(/:global\s+[^,]+/g, "");
    for (const match of local.matchAll(/\.([\w-]+)/g))
      for (const component of members.get(match[1]) ?? []) components.add(component);
  }
  return components;
}

/** Selector text of an ink rule: the transcript's reading surfaces own their text roles. */
const transcriptSelector = /\.agent-markdown|\[data-chat-message-surface\b|\.transcript-/;
/** A text color read straight from the content base (K12): use --ui-text-* or a transcript ink role. */
const baseContentInk = /var\(\s*--color-content(?![\w-])/;

/**
 * True for a `color` declaration in transcript CSS that takes its ink from var(--color-content),
 * directly or through color-mix(). Transcript CSS is src/features/sessions/ui/**, and the
 * .agent-markdown, [data-chat-message-surface] and .transcript-* rules in the shared stylesheets.
 */
export function transcriptBaseInk(file, { property, value, selectors }, tokenBlock = false) {
  // The transcript ink and surface roles are defined once, in transcript-surface.css.
  if (/^--transcript-(?:ink|surface)-/.test(property))
    return !file.endsWith("/transcript-surface.css");
  if (tokenBlock || property !== "color" || !baseContentInk.test(value)) return false;
  if (file.startsWith("src/features/sessions/ui/")) return true;
  return (
    (file === "src/styles/index.css" || file === "src/styles/bycoda.css") &&
    selectors.some((selector) => transcriptSelector.test(selector))
  );
}

/** Selector text of a workbench pane root: the rail, the session sidebar and framed panes. */
const paneRootSelector =
  /\[data-side-pane\b|\.bycoda-sidebar\b|\.bycoda-project-rail\b|\.sidebar-pane\b|\.sidebar-glass\b|\.body-glass\b|\[data-surface-frame=["']?pane["']?\]/;

/**
 * True for a declaration that erases the 1px edge between workbench panes: a border, border-width
 * or border-color on a pane root that is 0, none, hidden or transparent. The edge colour and
 * width are owned by --ui-pane-border (src/styles/index.css, pinned by paneBorderContrast.test.ts);
 * a pane that must not show an edge drops the frame via its Surface edge prop, not by hiding it.
 */
export function paneEdgeErased({ property, value, selectors }, tokenBlock = false) {
  if (
    tokenBlock ||
    !/^border(?:-(?:inline|block)-(?:start|end)|-top|-right|-bottom|-left)?(?:-color|-width)?$/.test(
      property,
    )
  )
    return false;
  if (!selectors.some((selector) => paneRootSelector.test(selector))) return false;
  return /^\s*(?:0(?:px)?|none|hidden|transparent)\b/.test(value);
}
