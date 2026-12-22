import type { Expr } from './ast.ts';
import { identifierKey } from './identifiers.ts';
import { TokenParser } from './token-parser.ts';

export abstract class LambdaParser extends TokenParser {
  protected lambda(): Expr | undefined {
    const isName = (ahead: number) =>
      ['word', 'identifier'].includes(this.peek(ahead).kind);
    if (isName(0) && this.has('->', 1)) {
      const parameter = this.name().name;
      this.expect('->');
      return {
        type: 'lambda',
        parameters: [parameter],
        body: this.expression(),
      };
    }
    if (!this.has('(') || !isName(1)) {
      return;
    }
    let offset = 2;
    while (this.has(',', offset) && isName(offset + 1)) {
      offset += 2;
    }
    if (!this.has(')', offset) || !this.has('->', offset + 1)) {
      return;
    }
    this.expect('(');
    const parameters = this.list(() => this.name().name);
    this.expect(')');
    this.expect('->');
    if (new Set(parameters.map(identifierKey)).size !== parameters.length) {
      this.error('Duplicate lambda parameter');
    }
    return { type: 'lambda', parameters, body: this.expression() };
  }

  protected abstract expression(minimum?: number): Expr;
}
