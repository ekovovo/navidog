//! Dialect-agnostic relational database traits, unified value & metadata types,
//! SQL generation helpers, in-process dataset store, and SSH port-forwarding tunnel.

pub mod dataset;
pub mod sql_helpers;
pub mod traits;
pub mod tunnel;
pub mod types;

pub use dataset::{
    DatasetCellDetail, DatasetRowSnapshot, DatasetStats, GridDataset, get_dataset, insert_dataset,
    parse_cell_from_input, remove_dataset,
};
pub use sql_helpers::{
    build_order_by, build_row_change_sql, build_where_clause, format_cell_sql, quote_ident,
    quote_string, quote_table,
};
pub use traits::{ConnectSecrets, Driver, Session};
pub use tunnel::SshTunnel;
pub use types::*;
