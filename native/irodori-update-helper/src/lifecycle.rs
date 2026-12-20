//! Shared activation decisions and durable envelope. No platform, package or
//! fixture-specific operations belong here.
use crate::control;
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use sha2::{Digest, Sha256};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Ticket {
    pub installation: String,
    pub profile: String,
    pub offer: String,
    pub attempt: String,
    pub process: u64,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub enum Phase {
    Removing,
    Ready,
    Switching(Ticket),
    Launching(Ticket),
    Restoring(Ticket),
    Guarded(Ticket),
    Healthy(Ticket),
}

pub fn nonce() -> Result<String> {
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes)?;
    Ok(hex::encode(bytes))
}

impl Phase {
    pub fn check_guard(&self) -> Result<()> {
        if control::exists(control::GUARD)? {
            let (Self::Guarded(ticket) | Self::Healthy(ticket)) = self else {
                bail!("conflicting data guard");
            };
            ensure!(
                control::read(control::GUARD)? == serde_json::to_vec(ticket)?,
                "wrong data guard"
            );
        } else {
            ensure!(!matches!(self, Self::Guarded(_)), "missing data guard");
        }
        Ok(())
    }

    // Never infer failure from silence. Once a data grant is possible an
    // earlier editor may no longer be able to read a migrated workspace.
    pub fn restoring(&self) -> Result<Self> {
        self.check_guard()?;
        let Self::Launching(ticket) = self else {
            bail!("unsafe rollback")
        };
        Ok(Self::Restoring(ticket.clone()))
    }

    // Both strategies must durably transition to Guarded first. Persist
    // separate evidence before revealing the fresh, in-memory challenge.
    pub fn grant(&self) -> Result<String> {
        let Self::Guarded(ticket) = self else {
            bail!("no launch to admit")
        };
        control::write_guard(&serde_json::to_vec(ticket)?)?;
        nonce()
    }

    pub fn healthy(&self, challenge: &str, response: &str) -> Result<Self> {
        self.check_guard()?;
        let Self::Guarded(ticket) = self else {
            bail!("no outstanding grant")
        };
        ensure!(challenge == response, "not healthy");
        Ok(Self::Healthy(ticket.clone()))
    }
}

pub fn encode(record: &impl Serialize) -> Result<Vec<u8>> {
    let record = serde_json::to_string(record)?;
    let bytes = format!(
        "IRODORI1\n{}\n{record}",
        hex::encode(Sha256::digest(record.as_bytes()))
    );
    ensure!(bytes.len() <= control::MAX_CONTROL, "oversize journal");
    Ok(bytes.into_bytes())
}

pub fn decode<T: DeserializeOwned>(bytes: &[u8]) -> Result<T> {
    let mut parts = bytes.splitn(3, |b| *b == b'\n');
    ensure!(parts.next() == Some(b"IRODORI1"), "unknown journal");
    let checksum = parts.next().context("missing checksum")?;
    let record = parts.next().context("missing record")?;
    ensure!(
        hex::encode(Sha256::digest(record)).as_bytes() == checksum,
        "damaged journal"
    );
    Ok(serde_json::from_slice(record)?)
}
