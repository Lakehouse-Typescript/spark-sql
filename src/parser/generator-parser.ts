import type { From, Pivot, SelectedColumn } from './ast.ts';
import { expressionPrecedence } from './expression-precedence.ts';
import { identifierKey } from './identifiers.ts';
import { LiteralParser } from './literal-parser.ts';

export abstract class GeneratorParser extends LiteralParser {
  protected pivot(): Pivot {
    this.expect('pivot');
    this.expect('(');
    const aggregates = this.list(() => this.selectedColumn());
    this.expect('for');
    const multiple = this.take('(');
    const keys = multiple
      ? this.list(() => this.expression())
      : [this.expression(expressionPrecedence.predicate + 1)];
    if (multiple) {
      this.expect(')');
    }
    this.expect('in');
    this.expect('(');
    const values = this.list(() => {
      if (keys.length > 1) {
        this.expect('(');
      }
      const expressions =
        keys.length > 1
          ? this.list(() => this.expression())
          : [this.expression()];
      if (keys.length > 1) {
        this.expect(')');
      }
      const alias =
        this.take('as') || this.canName() ? this.name() : undefined;
      return { expressions, alias };
    });
    this.expect(')');
    this.expect(')');
    if (values.some((value) => value.expressions.length !== keys.length)) {
      this.error('PIVOT values must match the number of keys');
    }
    return { aggregates, keys, values };
  }

  protected selectedColumn(): SelectedColumn {
    const expr = this.expression();
    if (this.take('as')) {
      const aliases = this.columnNames();
      return aliases ? { expr, aliases } : { expr, alias: this.name() };
    }
    return { expr, alias: this.canName() ? this.name() : undefined };
  }

  protected lateralView(): From {
    this.expect('lateral');
    this.expect('view');
    const outer = this.take('outer');
    const name = identifierKey(this.name().name);
    const suffix = name.endsWith('_outer');
    const generator = suffix ? name.slice(0, -'_outer'.length) : name;
    if (
      generator !== 'explode' &&
      generator !== 'posexplode' &&
      generator !== 'inline'
    ) {
      this.error(`Unsupported LATERAL VIEW generator: ${name}`);
    }
    this.expect('(');
    const value = this.expression();
    this.expect(')');
    const alias =
      this.canName() && !(this.has('pivot') && this.has('(', 1))
        ? this.name().name
        : `__lateral_view_${this.position}`;
    const columnNames = this.take('as')
      ? this.list(() => this.name())
      : undefined;
    return {
      type: 'unnest',
      value,
      alias,
      columnNames,
      ordinality: false,
      generator,
      outer: outer || suffix,
    };
  }
}
