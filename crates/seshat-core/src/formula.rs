use std::collections::HashMap;

use chrono::{Datelike, NaiveDate};

use crate::models::ValueType;

const MAX_FORMULA_LEN: usize = 512;
const MAX_AST_DEPTH: usize = 32;

/// Input value for a single property on an entity, used during formula evaluation.
#[derive(Debug, Clone, Default)]
pub struct FormulaPropInput {
    pub value_number: Option<f64>,
    pub value_text: Option<String>,
    pub value_bool: Option<bool>,
}

/// Evaluated result of a dynamic property formula.
#[derive(Debug, Clone, PartialEq)]
pub enum FormulaValue {
    Number(f64),
    Text(String),
    Bool(bool),
}

impl FormulaValue {
    /// Converts this value into the `(value_number, value_text, value_bool)` tuple
    /// matching the target predicate's `ValueType`.
    pub fn into_fact_columns(
        self,
        target_type: ValueType,
    ) -> (Option<f64>, Option<String>, Option<bool>) {
        match (self, target_type) {
            (FormulaValue::Number(n), ValueType::Text) => {
                let s = if (n - n.round()).abs() < 1e-9 {
                    format!("{}", n.round() as i64)
                } else {
                    format!("{n}")
                };
                (None, Some(s), None)
            }
            (FormulaValue::Number(n), _) => (Some(n), None, None),
            (FormulaValue::Text(s), _) => (None, Some(s), None),
            (FormulaValue::Bool(b), _) => (None, None, Some(b)),
        }
    }
}

/// Evaluation context for a single entity on a given calendar date.
#[derive(Debug, Clone)]
pub struct FormulaContext {
    pub today: NaiveDate,
    props: HashMap<String, FormulaPropInput>,
}

impl FormulaContext {
    pub fn new(today: NaiveDate) -> Self {
        Self {
            today,
            props: HashMap::new(),
        }
    }

    pub fn insert(&mut self, slug: &str, input: FormulaPropInput) {
        let key = normalize_slug_key(slug);
        if key.is_empty() {
            return;
        }
        self.props.insert(key.clone(), input.clone());
        let underscored = key.replace('-', "_");
        if underscored != key {
            self.props.entry(underscored).or_insert(input);
        }
    }

    pub fn get(&self, name: &str) -> Option<&FormulaPropInput> {
        let key = normalize_slug_key(name);
        if let Some(v) = self.props.get(&key) {
            return Some(v);
        }
        let underscored = key.replace('-', "_");
        if let Some(v) = self.props.get(&underscored) {
            return Some(v);
        }
        let hyphenated = key.replace('_', "-");
        if let Some(v) = self.props.get(&hyphenated) {
            return Some(v);
        }
        None
    }

    /// Looks up a date property, with bilingual fallback between `geburtsdatum` and `birthday`
    /// so the built-in `age(geburtsdatum)` formula works in both German and English workspaces.
    fn get_date_prop(&self, name: &str) -> Option<&FormulaPropInput> {
        if let Some(v) = self.get(name) {
            return Some(v);
        }
        let key = normalize_slug_key(name);
        match key.as_str() {
            "geburtsdatum" | "geburtstag" => self
                .get("birthday")
                .or_else(|| self.get("geburtstag"))
                .or_else(|| self.get("geburtsdatum"))
                .or_else(|| self.get("birth-date"))
                .or_else(|| self.get("date-of-birth")),
            "birthday" | "birth-date" | "date-of-birth" => self
                .get("geburtsdatum")
                .or_else(|| self.get("geburtstag"))
                .or_else(|| self.get("birthday")),
            _ => None,
        }
    }
}

fn normalize_slug_key(s: &str) -> String {
    s.trim().to_lowercase()
}

#[derive(Debug, Clone, PartialEq)]
enum ParsedDate {
    Full(NaiveDate),
    MonthDay { month: u32, day: u32 },
}

/// Parses ISO dates (`YYYY-MM-DD`, ISO timestamps), German dates (`DD.MM.YYYY`),
/// and yearless birthdays (`--MM-DD`, `DD.MM.`).
fn parse_date_str(raw: &str) -> Option<ParsedDate> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    // vCard 4.0 yearless birthday: --MM-DD or --MMDD
    if let Some(rest) = trimmed.strip_prefix("--") {
        let digits: String = rest.chars().filter(|c| c.is_ascii_digit()).collect();
        if digits.len() == 4 {
            let month: u32 = digits[0..2].parse().ok()?;
            let day: u32 = digits[2..4].parse().ok()?;
            if is_valid_month_day(month, day) {
                return Some(ParsedDate::MonthDay { month, day });
            }
        }
        return None;
    }

    // ISO date or timestamp: YYYY-MM-DD...
    if trimmed.len() >= 10 {
        let prefix = &trimmed[..10];
        if let Ok(d) = NaiveDate::parse_from_str(prefix, "%Y-%m-%d") {
            return Some(ParsedDate::Full(d));
        }
    }

    // German dotted format: DD.MM.YYYY or DD.MM.
    if trimmed.contains('.') {
        let parts: Vec<&str> = trimmed.split('.').collect();
        if parts.len() >= 2 {
            let day: u32 = parts[0].trim().parse().ok()?;
            let month: u32 = parts[1].trim().parse().ok()?;
            if !is_valid_month_day(month, day) {
                return None;
            }
            let year_part = parts.get(2).map(|s| s.trim()).unwrap_or("");
            if year_part.is_empty() {
                return Some(ParsedDate::MonthDay { month, day });
            }
            if year_part.len() == 4 {
                let year: i32 = year_part.parse().ok()?;
                if let Some(d) = NaiveDate::from_ymd_opt(year, month, day) {
                    return Some(ParsedDate::Full(d));
                }
            }
        }
    }

    // Slash format: YYYY/MM/DD
    if trimmed.len() == 10 {
        if let Ok(d) = NaiveDate::parse_from_str(trimmed, "%Y/%m/%d") {
            return Some(ParsedDate::Full(d));
        }
    }

    None
}

fn is_valid_month_day(month: u32, day: u32) -> bool {
    if !(1..=12).contains(&month) || day == 0 {
        return false;
    }
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => 29,
        _ => return false,
    };
    day <= max_day
}

fn compute_age_years(birth: NaiveDate, today: NaiveDate) -> Option<i32> {
    if birth > today {
        return None;
    }
    let mut years = today.year() - birth.year();
    if (today.month(), today.day()) < (birth.month(), birth.day()) {
        years -= 1;
    }
    if years < 0 {
        None
    } else {
        Some(years)
    }
}

fn compute_age_text(birth: NaiveDate, today: NaiveDate) -> Option<String> {
    if birth > today {
        return None;
    }
    let mut years = today.year() - birth.year();
    let mut months = today.month() as i32 - birth.month() as i32;
    if today.day() < birth.day() {
        months -= 1;
    }
    if months < 0 {
        years -= 1;
        months += 12;
    }
    if years < 0 {
        return None;
    }

    if years == 0 && months == 0 {
        let days = (today - birth).num_days();
        return Some(if days == 1 {
            "1 Tag".to_string()
        } else {
            format!("{days} Tage")
        });
    }

    let y_part = match years {
        0 => None,
        1 => Some("1 Jahr".to_string()),
        n => Some(format!("{n} Jahre")),
    };
    let m_part = match months {
        0 => None,
        1 => Some("1 Monat".to_string()),
        n => Some(format!("{n} Monate")),
    };

    match (y_part, m_part) {
        (Some(y), Some(m)) => Some(format!("{y}, {m}")),
        (Some(y), None) => Some(y),
        (None, Some(m)) => Some(m),
        (None, None) => Some("0 Tage".to_string()),
    }
}

fn anniversary_date_in_year(year: i32, month: u32, day: u32) -> Option<NaiveDate> {
    NaiveDate::from_ymd_opt(year, month, day).or_else(|| {
        // Handle Feb 29 in non-leap years gracefully -> Feb 28
        if month == 2 && day == 29 {
            NaiveDate::from_ymd_opt(year, 2, 28)
        } else {
            None
        }
    })
}

fn compute_days_until_anniversary(month: u32, day: u32, today: NaiveDate) -> Option<i64> {
    let this_year = anniversary_date_in_year(today.year(), month, day)?;
    let target = if this_year >= today {
        this_year
    } else {
        anniversary_date_in_year(today.year() + 1, month, day)?
    };
    Some((target - today).num_days())
}

// ==================== Tokenizer ====================

#[derive(Debug, Clone, PartialEq)]
enum Token {
    Number(f64),
    Ident(String),
    Plus,
    Minus,
    Star,
    Slash,
    LParen,
    RParen,
    Comma,
}

fn tokenize(input: &str) -> Result<Vec<Token>, String> {
    if input.len() > MAX_FORMULA_LEN {
        return Err(format!(
            "Formel ist zu lang (maximal {MAX_FORMULA_LEN} Zeichen)."
        ));
    }

    let chars: Vec<char> = input.chars().collect();
    let mut tokens = Vec::new();
    let mut i = 0;

    while i < chars.len() {
        let c = chars[i];
        if c.is_whitespace() {
            i += 1;
            continue;
        }
        match c {
            '+' => {
                tokens.push(Token::Plus);
                i += 1;
            }
            '-' => {
                tokens.push(Token::Minus);
                i += 1;
            }
            '*' => {
                tokens.push(Token::Star);
                i += 1;
            }
            '/' => {
                tokens.push(Token::Slash);
                i += 1;
            }
            '(' => {
                tokens.push(Token::LParen);
                i += 1;
            }
            ')' => {
                tokens.push(Token::RParen);
                i += 1;
            }
            ',' => {
                tokens.push(Token::Comma);
                i += 1;
            }
            d if d.is_ascii_digit() || d == '.' => {
                let start = i;
                let mut seen_dot = d == '.';
                i += 1;
                while i < chars.len() {
                    let ch = chars[i];
                    if ch.is_ascii_digit() {
                        i += 1;
                    } else if ch == '.' && !seen_dot {
                        seen_dot = true;
                        i += 1;
                    } else {
                        break;
                    }
                }
                let raw: String = chars[start..i].iter().collect();
                let num: f64 = raw
                    .parse()
                    .map_err(|_| format!("Ungültige Zahl in Formel: „{raw}“"))?;
                if !num.is_finite() {
                    return Err(format!("Ungültige Zahl in Formel: „{raw}“"));
                }
                tokens.push(Token::Number(num));
            }
            a if is_ident_start(a) => {
                let start = i;
                i += 1;
                while i < chars.len() {
                    let ch = chars[i];
                    if is_ident_continue(ch) {
                        i += 1;
                    } else if ch == '-' && i + 1 < chars.len() && is_ident_continue(chars[i + 1]) {
                        // Allow hyphenated property slugs like `kauf-preis` when no spaces surround `-`
                        i += 1;
                    } else {
                        break;
                    }
                }
                let ident: String = chars[start..i].iter().collect();
                tokens.push(Token::Ident(ident));
            }
            other => {
                return Err(format!("Unerwartetes Zeichen in Formel: „{other}“"));
            }
        }
    }

    Ok(tokens)
}

fn is_ident_start(c: char) -> bool {
    c.is_alphabetic() || c == '_'
}

fn is_ident_continue(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

// ==================== AST & Recursive-Descent Parser ====================

#[derive(Debug, Clone)]
enum Expr {
    Number(f64),
    Ident(String),
    UnaryNeg(Box<Expr>),
    Binary {
        op: BinOp,
        lhs: Box<Expr>,
        rhs: Box<Expr>,
    },
    Call {
        name: String,
        args: Vec<Expr>,
    },
}

#[derive(Debug, Clone, Copy)]
enum BinOp {
    Add,
    Sub,
    Mul,
    Div,
}

struct Parser {
    tokens: Vec<Token>,
    pos: usize,
    depth: usize,
}

impl Parser {
    fn new(tokens: Vec<Token>) -> Self {
        Self {
            tokens,
            pos: 0,
            depth: 0,
        }
    }

    fn peek(&self) -> Option<&Token> {
        self.tokens.get(self.pos)
    }

    fn next(&mut self) -> Option<Token> {
        if self.pos < self.tokens.len() {
            let t = self.tokens[self.pos].clone();
            self.pos += 1;
            Some(t)
        } else {
            None
        }
    }

    fn parse_all(&mut self) -> Result<Expr, String> {
        if self.tokens.is_empty() {
            return Err("Formel darf nicht leer sein.".to_string());
        }
        let expr = self.parse_add_sub()?;
        if let Some(extra) = self.peek() {
            return Err(format!("Unerwartetes Token in Formel: {extra:?}"));
        }
        Ok(expr)
    }

    fn enter(&mut self) -> Result<(), String> {
        self.depth += 1;
        if self.depth > MAX_AST_DEPTH {
            return Err("Formel ist zu tief verschachtelt.".to_string());
        }
        Ok(())
    }

    fn leave(&mut self) {
        self.depth = self.depth.saturating_sub(1);
    }

    fn parse_add_sub(&mut self) -> Result<Expr, String> {
        self.enter()?;
        let mut lhs = self.parse_mul_div()?;
        while let Some(tok) = self.peek() {
            let op = match tok {
                Token::Plus => BinOp::Add,
                Token::Minus => BinOp::Sub,
                _ => break,
            };
            self.next();
            let rhs = self.parse_mul_div()?;
            lhs = Expr::Binary {
                op,
                lhs: Box::new(lhs),
                rhs: Box::new(rhs),
            };
        }
        self.leave();
        Ok(lhs)
    }

    fn parse_mul_div(&mut self) -> Result<Expr, String> {
        self.enter()?;
        let mut lhs = self.parse_unary()?;
        while let Some(tok) = self.peek() {
            let op = match tok {
                Token::Star => BinOp::Mul,
                Token::Slash => BinOp::Div,
                _ => break,
            };
            self.next();
            let rhs = self.parse_unary()?;
            lhs = Expr::Binary {
                op,
                lhs: Box::new(lhs),
                rhs: Box::new(rhs),
            };
        }
        self.leave();
        Ok(lhs)
    }

    fn parse_unary(&mut self) -> Result<Expr, String> {
        self.enter()?;
        let res = match self.peek() {
            Some(Token::Minus) => {
                self.next();
                let inner = self.parse_unary()?;
                Ok(Expr::UnaryNeg(Box::new(inner)))
            }
            Some(Token::Plus) => {
                self.next();
                self.parse_unary()
            }
            _ => self.parse_primary(),
        };
        self.leave();
        res
    }

    fn parse_primary(&mut self) -> Result<Expr, String> {
        match self.next() {
            Some(Token::Number(n)) => Ok(Expr::Number(n)),
            Some(Token::Ident(name)) => {
                if matches!(self.peek(), Some(Token::LParen)) {
                    self.next(); // consume '('
                    let mut args = Vec::new();
                    if !matches!(self.peek(), Some(Token::RParen)) {
                        loop {
                            args.push(self.parse_add_sub()?);
                            match self.peek() {
                                Some(Token::Comma) => {
                                    self.next();
                                }
                                Some(Token::RParen) => break,
                                _ => {
                                    return Err(format!(
                                        "Erwartete ',' oder ')' in Funktionsaufruf {name}(...)."
                                    ));
                                }
                            }
                        }
                    }
                    if !matches!(self.next(), Some(Token::RParen)) {
                        return Err(format!("Fehlende schließende Klammer ')' für {name}(...)."));
                    }
                    Ok(Expr::Call {
                        name: name.to_lowercase(),
                        args,
                    })
                } else {
                    Ok(Expr::Ident(name))
                }
            }
            Some(Token::LParen) => {
                let inner = self.parse_add_sub()?;
                if !matches!(self.next(), Some(Token::RParen)) {
                    return Err("Fehlende schließende Klammer ')'.".to_string());
                }
                Ok(inner)
            }
            other => Err(format!("Unerwarteter Ausdruck in Formel: {other:?}")),
        }
    }
}

fn validate_ast(expr: &Expr) -> Result<(), String> {
    match expr {
        Expr::Number(_) | Expr::Ident(_) => Ok(()),
        Expr::UnaryNeg(inner) => validate_ast(inner),
        Expr::Binary { lhs, rhs, .. } => {
            validate_ast(lhs)?;
            validate_ast(rhs)
        }
        Expr::Call { name, args } => {
            match name.as_str() {
                "age" | "age_text" | "days_until_anniversary" | "days_since" | "days_until"
                | "months_since" | "year" | "month" | "month_name" => {
                    if args.len() != 1 || !matches!(args[0], Expr::Ident(_)) {
                        return Err(format!(
                            "Funktion {name}(...) erwartet genau einen Eigenschafts-Slug, z. B. {name}(geburtsdatum)."
                        ));
                    }
                }
                "abs" | "floor" | "ceil" => {
                    if args.len() != 1 {
                        return Err(format!("Funktion {name}(x) erwartet genau 1 Argument."));
                    }
                    validate_ast(&args[0])?;
                }
                "round" => {
                    if args.is_empty() || args.len() > 2 {
                        return Err(
                            "Funktion round(x[, nachkommastellen]) erwartet 1 oder 2 Argumente."
                                .to_string(),
                        );
                    }
                    for a in args {
                        validate_ast(a)?;
                    }
                }
                "min" | "max" => {
                    if args.len() < 2 {
                        return Err(format!(
                            "Funktion {name}(a, b, ...) erwartet mindestens 2 Argumente."
                        ));
                    }
                    for a in args {
                        validate_ast(a)?;
                    }
                }
                unknown => {
                    return Err(format!(
                        "Unbekannte Funktion „{unknown}“. Erlaubt: age, age_text, days_until_anniversary, days_since, days_until, months_since, year, month, month_name, round, abs, floor, ceil, min, max."
                    ));
                }
            }
            Ok(())
        }
    }
}

// ==================== Evaluator ====================

fn eval_expr(expr: &Expr, ctx: &FormulaContext) -> Option<FormulaValue> {
    match expr {
        Expr::Number(n) => Some(FormulaValue::Number(*n)),
        Expr::Ident(name) => resolve_ident_value(name, ctx),
        Expr::UnaryNeg(inner) => {
            let n = eval_num(inner, ctx)?;
            let res = -n;
            res.is_finite().then_some(FormulaValue::Number(res))
        }
        Expr::Binary { op, lhs, rhs } => {
            let l = eval_num(lhs, ctx)?;
            let r = eval_num(rhs, ctx)?;
            let res = match op {
                BinOp::Add => l + r,
                BinOp::Sub => l - r,
                BinOp::Mul => l * r,
                BinOp::Div => {
                    if r.abs() < 1e-12 {
                        return None;
                    }
                    l / r
                }
            };
            res.is_finite().then_some(FormulaValue::Number(res))
        }
        Expr::Call { name, args } => eval_call(name, args, ctx),
    }
}

fn eval_num(expr: &Expr, ctx: &FormulaContext) -> Option<f64> {
    match eval_expr(expr, ctx)? {
        FormulaValue::Number(n) if n.is_finite() => Some(n),
        _ => None,
    }
}

fn resolve_ident_value(name: &str, ctx: &FormulaContext) -> Option<FormulaValue> {
    if let Some(prop) = ctx.get(name) {
        if let Some(n) = prop.value_number {
            if n.is_finite() {
                return Some(FormulaValue::Number(n));
            }
        }
        if let Some(ref t) = prop.value_text {
            // Allow numeric strings like "42,5" or "42.5" if a property was stored as text
            let normalized = t.trim().replace(',', ".");
            if let Ok(n) = normalized.parse::<f64>() {
                if n.is_finite() {
                    return Some(FormulaValue::Number(n));
                }
            }
            return Some(FormulaValue::Text(t.clone()));
        }
        if let Some(b) = prop.value_bool {
            return Some(FormulaValue::Bool(b));
        }
        return None;
    }

    // Fallback: if user wrote `a-b` without spaces (and `a-b` is not a hyphenated slug),
    // evaluate as left-to-right subtraction of parts.
    if name.contains('-') {
        let mut parts = name.split('-');
        let first = parts.next()?;
        let mut acc = lookup_part_as_number(first, ctx)?;
        for part in parts {
            let rhs = lookup_part_as_number(part, ctx)?;
            acc -= rhs;
        }
        return acc.is_finite().then_some(FormulaValue::Number(acc));
    }

    None
}

fn lookup_part_as_number(part: &str, ctx: &FormulaContext) -> Option<f64> {
    if let Ok(n) = part.parse::<f64>() {
        return n.is_finite().then_some(n);
    }
    let prop = ctx.get(part)?;
    if let Some(n) = prop.value_number {
        return n.is_finite().then_some(n);
    }
    if let Some(ref t) = prop.value_text {
        let n = t.trim().replace(',', ".").parse::<f64>().ok()?;
        return n.is_finite().then_some(n);
    }
    None
}

fn eval_call(name: &str, args: &[Expr], ctx: &FormulaContext) -> Option<FormulaValue> {
    match name {
        "age" => {
            let slug = extract_ident_arg(args)?;
            let raw = ctx.get_date_prop(slug)?.value_text.as_deref()?;
            match parse_date_str(raw)? {
                ParsedDate::Full(d) => compute_age_years(d, ctx.today)
                    .map(|y| FormulaValue::Number(y as f64)),
                ParsedDate::MonthDay { .. } => None,
            }
        }
        "age_text" => {
            let slug = extract_ident_arg(args)?;
            let raw = ctx.get_date_prop(slug)?.value_text.as_deref()?;
            match parse_date_str(raw)? {
                ParsedDate::Full(d) => compute_age_text(d, ctx.today).map(FormulaValue::Text),
                ParsedDate::MonthDay { .. } => None,
            }
        }
        "days_until_anniversary" => {
            let slug = extract_ident_arg(args)?;
            let raw = ctx.get_date_prop(slug)?.value_text.as_deref()?;
            let (month, day) = match parse_date_str(raw)? {
                ParsedDate::Full(d) => (d.month(), d.day()),
                ParsedDate::MonthDay { month, day } => (month, day),
            };
            compute_days_until_anniversary(month, day, ctx.today)
                .map(|days| FormulaValue::Number(days as f64))
        }
        "days_since" => {
            let slug = extract_ident_arg(args)?;
            let raw = ctx.get_date_prop(slug)?.value_text.as_deref()?;
            match parse_date_str(raw)? {
                ParsedDate::Full(d) => {
                    Some(FormulaValue::Number((ctx.today - d).num_days() as f64))
                }
                ParsedDate::MonthDay { .. } => None,
            }
        }
        "days_until" => {
            let slug = extract_ident_arg(args)?;
            let raw = ctx.get_date_prop(slug)?.value_text.as_deref()?;
            match parse_date_str(raw)? {
                ParsedDate::Full(d) => {
                    Some(FormulaValue::Number((d - ctx.today).num_days() as f64))
                }
                ParsedDate::MonthDay { .. } => None,
            }
        }
        "months_since" => {
            let slug = extract_ident_arg(args)?;
            let raw = ctx.get_date_prop(slug)?.value_text.as_deref()?;
            match parse_date_str(raw)? {
                ParsedDate::Full(d) => {
                    let mut months =
                        (ctx.today.year() - d.year()) * 12 + (ctx.today.month() as i32 - d.month() as i32);
                    if ctx.today.day() < d.day() {
                        months -= 1;
                    }
                    Some(FormulaValue::Number(months as f64))
                }
                ParsedDate::MonthDay { .. } => None,
            }
        }
        "year" => {
            let slug = extract_ident_arg(args)?;
            let raw = ctx.get_date_prop(slug)?.value_text.as_deref()?;
            match parse_date_str(raw)? {
                ParsedDate::Full(d) => Some(FormulaValue::Number(d.year() as f64)),
                ParsedDate::MonthDay { .. } => None,
            }
        }
        "month" => {
            let slug = extract_ident_arg(args)?;
            let raw = ctx.get_date_prop(slug)?.value_text.as_deref()?;
            let month = match parse_date_str(raw)? {
                ParsedDate::Full(d) => d.month(),
                ParsedDate::MonthDay { month, .. } => month,
            };
            Some(FormulaValue::Number(month as f64))
        }
        "month_name" => {
            let slug = extract_ident_arg(args)?;
            let raw = ctx.get_date_prop(slug)?.value_text.as_deref()?;
            let month = match parse_date_str(raw)? {
                ParsedDate::Full(d) => d.month(),
                ParsedDate::MonthDay { month, .. } => month,
            };
            let name = match month {
                1 => "Januar",
                2 => "Februar",
                3 => "März",
                4 => "April",
                5 => "Mai",
                6 => "Juni",
                7 => "Juli",
                8 => "August",
                9 => "September",
                10 => "Oktober",
                11 => "November",
                12 => "Dezember",
                _ => return None,
            };
            Some(FormulaValue::Text(name.to_string()))
        }
        "abs" => {
            let x = eval_num(args.first()?, ctx)?;
            Some(FormulaValue::Number(x.abs()))
        }
        "floor" => {
            let x = eval_num(args.first()?, ctx)?;
            Some(FormulaValue::Number(x.floor()))
        }
        "ceil" => {
            let x = eval_num(args.first()?, ctx)?;
            Some(FormulaValue::Number(x.ceil()))
        }
        "round" => {
            let x = eval_num(args.first()?, ctx)?;
            let digits = if let Some(d_expr) = args.get(1) {
                eval_num(d_expr, ctx)?.round().clamp(0.0, 8.0) as i32
            } else {
                0
            };
            let factor = 10_f64.powi(digits);
            let rounded = (x * factor).round() / factor;
            rounded.is_finite().then_some(FormulaValue::Number(rounded))
        }
        "min" => {
            let mut best: Option<f64> = None;
            for a in args {
                let v = eval_num(a, ctx)?;
                best = Some(match best {
                    Some(cur) => cur.min(v),
                    None => v,
                });
            }
            best.map(FormulaValue::Number)
        }
        "max" => {
            let mut best: Option<f64> = None;
            for a in args {
                let v = eval_num(a, ctx)?;
                best = Some(match best {
                    Some(cur) => cur.max(v),
                    None => v,
                });
            }
            best.map(FormulaValue::Number)
        }
        _ => None,
    }
}

fn extract_ident_arg(args: &[Expr]) -> Option<&str> {
    if args.len() != 1 {
        return None;
    }
    match &args[0] {
        Expr::Ident(s) => Some(s.as_str()),
        _ => None,
    }
}

// ==================== Public API ====================

/// Validates formula syntax and function signatures without needing entity data.
pub fn validate_formula(formula: &str) -> Result<(), String> {
    let trimmed = formula.trim();
    if trimmed.is_empty() {
        return Err("Formel darf nicht leer sein.".to_string());
    }
    let tokens = tokenize(trimmed)?;
    let mut parser = Parser::new(tokens);
    let ast = parser.parse_all()?;
    validate_ast(&ast)
}

/// Evaluates a formula string against `ctx`.
/// Returns `None` if the formula is invalid or required source properties are missing.
pub fn evaluate_formula(formula: &str, ctx: &FormulaContext) -> Option<FormulaValue> {
    let trimmed = formula.trim();
    if trimmed.is_empty() {
        return None;
    }
    let tokens = tokenize(trimmed).ok()?;
    let mut parser = Parser::new(tokens);
    let ast = parser.parse_all().ok()?;
    eval_expr(&ast, ctx)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ctx_on(y: i32, m: u32, d: u32) -> FormulaContext {
        FormulaContext::new(NaiveDate::from_ymd_opt(y, m, d).unwrap())
    }

    fn text_prop(s: &str) -> FormulaPropInput {
        FormulaPropInput {
            value_text: Some(s.to_string()),
            ..Default::default()
        }
    }

    fn num_prop(n: f64) -> FormulaPropInput {
        FormulaPropInput {
            value_number: Some(n),
            ..Default::default()
        }
    }

    #[test]
    fn age_handles_birthday_before_on_and_after_today() {
        // Today: 2026-06-15
        let mut ctx = ctx_on(2026, 6, 15);
        ctx.insert("geburtsdatum", text_prop("1985-06-14"));
        assert_eq!(
            evaluate_formula("age(geburtsdatum)", &ctx),
            Some(FormulaValue::Number(41.0))
        );

        ctx.insert("geburtsdatum", text_prop("1985-06-15"));
        assert_eq!(
            evaluate_formula("age(geburtsdatum)", &ctx),
            Some(FormulaValue::Number(41.0))
        );

        ctx.insert("geburtsdatum", text_prop("1985-06-16"));
        assert_eq!(
            evaluate_formula("age(geburtsdatum)", &ctx),
            Some(FormulaValue::Number(40.0))
        );

        // German dotted date format
        ctx.insert("geburtsdatum", text_prop("15.04.1990"));
        assert_eq!(
            evaluate_formula("age(geburtsdatum)", &ctx),
            Some(FormulaValue::Number(36.0))
        );
    }

    #[test]
    fn age_bilingual_birthday_alias_and_yearless_vcard() {
        let mut ctx = ctx_on(2026, 12, 27);
        ctx.insert("birthday", text_prop("2020-05-10"));
        assert_eq!(
            evaluate_formula("age(geburtsdatum)", &ctx),
            Some(FormulaValue::Number(6.0))
        );

        // Yearless vCard 4.0 birthday: age() is None, days_until_anniversary() works!
        let mut ctx2 = ctx_on(2026, 12, 27);
        ctx2.insert("geburtsdatum", text_prop("--01-05"));
        assert_eq!(evaluate_formula("age(geburtsdatum)", &ctx2), None);
        assert_eq!(
            evaluate_formula("days_until_anniversary(geburtsdatum)", &ctx2),
            Some(FormulaValue::Number(9.0))
        );
    }

    #[test]
    fn age_text_formats_years_months_days() {
        let mut ctx = ctx_on(2026, 12, 27);
        ctx.insert("geburtsdatum", text_prop("2022-06-27"));
        assert_eq!(
            evaluate_formula("age_text(geburtsdatum)", &ctx),
            Some(FormulaValue::Text("4 Jahre, 6 Monate".to_string()))
        );

        ctx.insert("geburtsdatum", text_prop("2025-11-27"));
        assert_eq!(
            evaluate_formula("age_text(geburtsdatum)", &ctx),
            Some(FormulaValue::Text("1 Jahr, 1 Monat".to_string()))
        );

        ctx.insert("geburtsdatum", text_prop("2026-12-10"));
        assert_eq!(
            evaluate_formula("age_text(geburtsdatum)", &ctx),
            Some(FormulaValue::Text("17 Tage".to_string()))
        );
    }

    #[test]
    fn leap_year_anniversary_and_days_since_until() {
        let mut ctx = ctx_on(2026, 2, 20);
        ctx.insert("geburtsdatum", text_prop("2000-02-29"));
        // 2026 is not a leap year -> Feb 28 -> 8 days from Feb 20
        assert_eq!(
            evaluate_formula("days_until_anniversary(geburtsdatum)", &ctx),
            Some(FormulaValue::Number(8.0))
        );

        ctx.insert("kaufdatum", text_prop("2026-02-10"));
        assert_eq!(
            evaluate_formula("days_since(kaufdatum)", &ctx),
            Some(FormulaValue::Number(10.0))
        );
        ctx.insert("ablaufdatum", text_prop("2026-03-02"));
        assert_eq!(
            evaluate_formula("days_until(ablaufdatum)", &ctx),
            Some(FormulaValue::Number(10.0))
        );
    }

    #[test]
    fn arithmetic_precedence_functions_and_hyphenated_slugs() {
        let mut ctx = ctx_on(2026, 12, 27);
        ctx.insert("kauf-preis", num_prop(19.99));
        ctx.insert("menge", num_prop(3.0));
        ctx.insert("rabatt", num_prop(5.0));

        assert_eq!(
            evaluate_formula("round(kauf-preis * menge - rabatt, 2)", &ctx),
            Some(FormulaValue::Number(54.97))
        );
        assert_eq!(
            evaluate_formula("min(menge, rabatt) + max(2, 4) * 3", &ctx),
            Some(FormulaValue::Number(15.0))
        );
        // Division by zero returns None safely
        ctx.insert("nullwert", num_prop(0.0));
        assert_eq!(evaluate_formula("menge / nullwert", &ctx), None);
    }

    #[test]
    fn year_month_and_month_name_extract_date_parts() {
        let mut ctx = ctx_on(2026, 12, 31);
        ctx.insert("datum", text_prop("2026-03-14"));
        assert_eq!(evaluate_formula("year(datum)", &ctx), Some(FormulaValue::Number(2026.0)));
        assert_eq!(evaluate_formula("month(datum)", &ctx), Some(FormulaValue::Number(3.0)));
        assert_eq!(
            evaluate_formula("month_name(datum)", &ctx),
            Some(FormulaValue::Text("März".to_string()))
        );

        // German dotted format
        ctx.insert("geburtsdatum", text_prop("09.11.1989"));
        assert_eq!(evaluate_formula("year(geburtsdatum)", &ctx), Some(FormulaValue::Number(1989.0)));
        assert_eq!(evaluate_formula("month(geburtsdatum)", &ctx), Some(FormulaValue::Number(11.0)));
        assert_eq!(
            evaluate_formula("month_name(geburtsdatum)", &ctx),
            Some(FormulaValue::Text("November".to_string()))
        );

        // Yearless birthday: year returns None, month & month_name still work
        ctx.insert("geburtsdatum", text_prop("--05-21"));
        assert_eq!(evaluate_formula("year(geburtsdatum)", &ctx), None);
        assert_eq!(evaluate_formula("month(geburtsdatum)", &ctx), Some(FormulaValue::Number(5.0)));
        assert_eq!(
            evaluate_formula("month_name(geburtsdatum)", &ctx),
            Some(FormulaValue::Text("Mai".to_string()))
        );
    }

    #[test]
    fn validate_formula_checks_syntax_and_unknown_functions() {
        assert!(validate_formula("age(geburtsdatum)").is_ok());
        assert!(validate_formula("year(datum)").is_ok());
        assert!(validate_formula("month(datum)").is_ok());
        assert!(validate_formula("month_name(datum)").is_ok());
        assert!(validate_formula("round(preis * 1.19, 2)").is_ok());
        assert!(validate_formula("unknown_fn(x)").is_err());
        assert!(validate_formula("age(123)").is_err());
        assert!(validate_formula("(1 + 2").is_err());
        assert!(validate_formula("").is_err());
    }
}
