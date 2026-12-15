export type PivotSqlOptions = {
    index: string;
    columns: string;
    values: string;
    maxRows: number;
    maxColumns: number;
    rankColumns?: 'SumDescKeyAsc' | 'WindowMeasureDescKeyAsc' | 'FirstLastDeclineDescKeyAsc';
    rankSql?: string;
};

/** Pack a checked aggregate query at the remote execution boundary. */
export function pivotSql(sql: string, options: PivotSqlOptions, dialect: "sqlite" | "postgres" | "uql" = "sqlite", textKey = false): string {
    const {maxRows, maxColumns} = options;
    if (![maxRows, maxColumns].every(n => Number.isSafeInteger(n) && n > 0)) {
        throw new Error('Pivot budgets must be positive safe integers');
    }
    const uql = dialect === 'uql';
    const quote = uql ? '`' : '"';
    const identifier = (name: string) => quote + name.replaceAll(quote, quote + quote) + quote;
    const materialized = uql ? '' : ' MATERIALIZED';
    const collation = uql ? "" : dialect === "sqlite" ? " COLLATE BINARY" : textKey ? ' COLLATE "C"' : "";
    const cells = dialect === "sqlite" ? "json_group_array(json_array(pivot_key, pivot_value) ORDER BY pivot_key)" :
        `json_agg(json_build_array(pivot_key, pivot_value) ORDER BY pivot_key${collation})::text`;
    if (options.rankColumns === 'WindowMeasureDescKeyAsc' && options.rankSql === undefined) {
        throw new Error('Checked pivot window ranking requires a ranking query');
    }
    const decline = options.rankColumns === 'FirstLastDeclineDescKeyAsc';
    const ranked = decline || options.rankColumns === 'SumDescKeyAsc' || options.rankSql !== undefined;
    const selection = ranked ? `, selected_keys AS${materialized} (
    ${options.rankSql
        ? `SELECT ${identifier(options.columns)} AS pivot_key FROM (${options.rankSql}) AS ranked
           WHERE ${identifier(options.values)} IS NOT NULL`
        : decline
            ? `SELECT pivot_key FROM (
                 SELECT pivot_key,
                        first_value(pivot_value) OVER (PARTITION BY pivot_key ORDER BY pivot_index) -
                        first_value(pivot_value) OVER (PARTITION BY pivot_key ORDER BY pivot_index DESC) AS decline
                 FROM coordinates WHERE pivot_value IS NOT NULL
               ) AS scored
               WHERE decline > 0
               GROUP BY pivot_key, decline
               ORDER BY decline DESC, pivot_key${collation} ASC
               LIMIT ${maxColumns}`
            : `SELECT pivot_key FROM coordinates
           GROUP BY pivot_key
           ORDER BY sum(pivot_value) DESC NULLS LAST, pivot_key${collation} ASC
           LIMIT ${maxColumns}`}
), selected_coordinates AS${materialized} (
    SELECT coordinates.* FROM coordinates JOIN selected_keys USING (pivot_key)
)` : '';
    const input = ranked ? 'selected_coordinates' : 'coordinates';
    const prefix = `WITH coordinates AS${materialized} (
    SELECT ${identifier(options.index)} AS pivot_index,
           ${identifier(options.columns)} AS pivot_key,
           ${identifier(options.values)} AS pivot_value
    FROM (${sql}) AS projected
)${selection}, axes AS${materialized} (
    SELECT count(DISTINCT pivot_index) AS row_count,
           count(DISTINCT pivot_key) AS column_count,
           (SELECT count(*) FROM coordinates WHERE pivot_index IS NULL OR pivot_key IS NULL) AS null_axes
    FROM ${input}
), duplicates AS${materialized} (
    SELECT 1 FROM coordinates
    GROUP BY pivot_index, pivot_key HAVING count(*) > 1
    LIMIT 1
 )`;
    const valid = `WHERE (SELECT row_count <= ${maxRows} AND column_count <= ${maxColumns} AND null_axes = 0 FROM axes)
      AND NOT EXISTS (SELECT 1 FROM duplicates)`;
    if (uql) {
        // Dynamic keys get stable slots across the whole result. A missing key
        // and a present key with a null value remain distinguishable.
        const fields = Array.from({length:maxColumns}, (_, i) =>
            `MAX(CASE WHEN slot = ${i+1} THEN pivot_key END) AS k${i}, MAX(CASE WHEN slot = ${i+1} THEN pivot_value END) AS v${i}`);
        return `${prefix}, numbered AS (
    SELECT pivot_index, pivot_key, pivot_value, DENSE_RANK() OVER (ORDER BY pivot_key) AS slot
    FROM ${input}
    ${valid}
), packed AS (
    SELECT pivot_index, ${fields.join(',\n           ')}
    FROM numbered GROUP BY pivot_index
)
SELECT packed.*, axes.*, (SELECT count(*) FROM duplicates) AS duplicate_coordinates
FROM axes LEFT JOIN packed ON TRUE ORDER BY pivot_index`;
    }
    return `${prefix}, packed AS (
    SELECT pivot_index, ${cells} AS cells
    FROM ${input}
    ${valid}
    GROUP BY pivot_index
)
SELECT pivot_index, cells, row_count, column_count, null_axes,
       EXISTS (SELECT 1 FROM duplicates) AS duplicate_coordinates
FROM axes LEFT JOIN packed ON TRUE
ORDER BY pivot_index`;
}

export const sqlitePivotSql = (sql: string, options: PivotSqlOptions) => pivotSql(sql, options);
