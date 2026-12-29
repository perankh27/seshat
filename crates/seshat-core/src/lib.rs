pub mod db;
pub mod export;
pub mod formula;
pub mod import_anytype;
pub mod import_bank;
pub mod import_email;
pub mod import_obsidian;
pub mod import_whatsapp;
pub mod merge;
pub mod models;
pub mod ocr;
pub mod parser;
pub mod pdf_text;
pub mod seed;
pub mod sync;
pub mod transcribe;
pub mod util;

use thiserror::Error;

#[derive(Debug, Error)]
pub enum CoreError {
    #[error("Database error: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),
    #[error("Serialization error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("Not found: {0}")]
    NotFound(String),
    #[error("Invalid input: {0}")]
    InvalidInput(String),
}

pub type Result<T> = std::result::Result<T, CoreError>;
