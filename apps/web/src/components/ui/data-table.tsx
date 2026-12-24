'use client';

import { useParams } from 'next/navigation';
import { isValidElement, useState, type ReactNode } from 'react';
import { shorten } from './table-text';
import { Icon } from './icon';

export interface DataColumn<Row> {
  readonly key: string;
  readonly header: string;
  readonly cell: (row: Row) => ReactNode;
  /** The field identifying the row on a phone. */
  readonly primary?: boolean;
  readonly align?: 'start' | 'end';
  /** Prefer this field in the phone summary. */
  readonly summary?: boolean;
  /** Explicit text for rich cells such as links. Never infer it from controls. */
  readonly preview?: (row: Row) => string;
  readonly maxChars?: number;
}

function DataRow<Row>({
  row,
  columns,
  primary,
  summary,
  extra,
  ar,
}: {
  row: Row;
  columns: readonly DataColumn<Row>[];
  primary: number;
  summary: number;
  extra: number;
  ar: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const cells = columns.map((column) => {
    const value = column.cell(row);
    // Plain text is safe to shorten. Numbers, money, controls and state badges
    // keep their original markup. Rich content opts in via preview.
    const plain =
      isValidElement<{ children: ReactNode; className?: string }>(value) &&
      value.type === 'bdi' &&
      !value.props.className &&
      typeof value.props.children === 'string'
        ? value.props.children
        : value;
    const text =
      column.preview?.(row) ??
      (typeof plain === 'string' && /\p{L}/u.test(plain) && column.align !== 'end' ? plain : null);
    const short = text === null ? null : shorten(text, column.maxChars ?? 32);
    return { column, text, short, value };
  });
  const hasPreview = cells.some(({ text, short, column }) => text !== short || column.preview);
  const toggle = expanded
    ? ar
      ? 'طي التفاصيل'
      : 'Collapse details'
    : ar
      ? 'عرض التفاصيل'
      : 'Show details';
  return (
    <tr role="row" data-expanded={expanded}>
      {cells.map(({ column, text, short, value }, index) => (
        <td
          key={column.key}
          role="cell"
          data-label={column.header}
          data-primary={index === primary || undefined}
          data-summary={index === summary || undefined}
          data-extra={index === extra || undefined}
          data-align={column.align ?? 'start'}
        >
          {index === primary && (
            <button
              type="button"
              className="pc-row-toggle"
              data-desktop={hasPreview}
              data-needed={columns.length > 2 || hasPreview}
              aria-expanded={expanded}
              title={toggle}
              aria-label={toggle + ' · ' + (text || column.header)}
              onClick={() => setExpanded(!expanded)}
            >
              <Icon name="chevron-down" size={16} />
            </button>
          )}
          {text !== null && (column.preview || short !== text) ? (
            <span className="pc-cell-preview" title={expanded ? undefined : text}>
              {column.preview ? (
                value
              ) : (
                <>
                  <span className="pc-cell-short" aria-hidden="true" dir="auto">
                    {short}
                  </span>
                  <span className="pc-cell-full" dir="auto">
                    {text}
                  </span>
                </>
              )}
            </span>
          ) : (
            value
          )}
        </td>
      ))}
    </tr>
  );
}

/** The same cells stay mounted when a row is opened, including form state. */
export function DataTable<Row>({
  caption,
  columns,
  rows,
  rowKey,
  scrollable = false,
}: {
  caption: string;
  columns: readonly DataColumn<Row>[];
  rows: readonly Row[];
  rowKey: (row: Row) => string;
  scrollable?: boolean;
}) {
  const ar = useParams()?.locale === 'ar';
  const primary = Math.max(
    0,
    columns.findIndex((column) => column.primary),
  );
  const secondary = columns.findIndex((column, i) => i !== primary && column.summary);
  const status = columns.findIndex(
    (column, i) => i !== primary && ['status', 'result', 'inForce'].includes(column.key),
  );
  const summary = status >= 0 ? status : secondary >= 0 ? secondary : primary === 0 ? 1 : 0;
  const extra = secondary !== summary ? secondary : -1;

  return (
    <div
      className="pc-table-container pc-table-responsive"
      {...(scrollable ? { role: 'region', 'aria-label': caption, tabIndex: 0 } : {})}
    >
      <table className="pc-table pc-table-stack" data-extra={extra >= 0} role="table">
        <caption className="pc-visually-hidden">{caption}</caption>
        <thead role="rowgroup">
          <tr role="row">
            {columns.map((column, index) => (
              <th
                key={column.key}
                role="columnheader"
                scope="col"
                data-primary={index === primary || undefined}
                data-summary={index === summary || undefined}
                data-extra={index === extra || undefined}
                data-align={column.align ?? 'start'}
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map((row) => (
            <DataRow
              key={rowKey(row)}
              row={row}
              columns={columns}
              primary={primary}
              summary={summary}
              extra={extra}
              ar={ar}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}
