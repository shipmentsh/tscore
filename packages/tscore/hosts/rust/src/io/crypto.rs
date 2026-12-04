use openssl::bn::{BigNum, BigNumContext, BigNumRef};
use openssl::derive::Deriver;
use openssl::ec::{EcGroup, EcKey, EcPoint};
use openssl::ecdsa::EcdsaSig;
use openssl::error::ErrorStack;
use openssl::hash::MessageDigest;
use openssl::nid::Nid;
use openssl::pkey::{Id, PKey, Private, Public};
use openssl::rsa::{Padding, Rsa, RsaPrivateKeyBuilder};
use openssl::sign::{RsaPssSaltlen, Signer, Verifier};
use openssl::symm::Cipher;
use serde::{Deserialize, Serialize};

use crate::encode;
use crate::engine::{Engine, Outgoing};

/// A key as `crypto.*` sends it: the JWK members, base64url.
#[derive(Deserialize, Serialize, Default)]
#[serde(default)]
pub(crate) struct Jwk {
    #[serde(skip_serializing_if = "Option::is_none")]
    kty: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    crv: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    k: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    x: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    y: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    d: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    n: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    e: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    p: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    q: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    dp: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    dq: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    qi: Option<String>,
}

enum Failure {
    Unsupported(String),
    Failed(String),
}

impl From<ErrorStack> for Failure {
    fn from(error: ErrorStack) -> Self {
        Failure::Failed(error.to_string())
    }
}

type Done<T> = Result<T, Failure>;

impl Engine {
    /// `crypto.*` with the system's OpenSSL, on a thread of its own: RSA keys and PBKDF2 take a while.
    pub(super) fn crypto(&self, message: Outgoing) {
        let engine = self.clone();
        std::thread::spawn(move || match run(&message) {
            Ok(value) => engine.answer(message.id, true, &value, false),
            Err(Failure::Unsupported(text)) => engine.refuse(message.id, "unsupported", &text),
            Err(Failure::Failed(text)) => engine.refuse(message.id, "failed", &text),
        });
    }
}

fn run(message: &Outgoing) -> Done<String> {
    let name = message.name.as_deref().unwrap_or("");
    let data = bytes(message.data.as_deref());
    let empty = Jwk::default();
    let key = message.key.as_ref().unwrap_or(&empty);
    let hash = || digest(message.hash.as_deref());
    Ok(match message.op.as_str() {
        "crypto.digest" => based(&openssl::hash::hash(hash()?, &data)?),
        "crypto.hmac" => {
            let key = PKey::hmac(&url(&key.k))?;
            based(&Signer::new(hash()?, &key)?.sign_oneshot_to_vec(&data)?)
        }
        "crypto.encrypt" | "crypto.decrypt" => based(&gcm(message, &url(&key.k), &data)?),
        "crypto.pbkdf2" => {
            let mut out = vec![0; message.length.unwrap_or(0) / 8];
            let salt = bytes(message.salt.as_deref());
            openssl::pkcs5::pbkdf2_hmac(&url(&key.k), &salt, message.iterations.unwrap_or(0), hash()?, &mut out)?;
            based(&out)
        }
        "crypto.generate" => encode(&generate(message)?),
        "crypto.sign" => based(&sign(name, key, hash, message.salt_length, &data)?),
        "crypto.verify" => verify(name, key, hash, message.salt_length, &data, &bytes(message.signature.as_deref()))?.to_string(),
        _ => based(&derive(name, key, message.public.as_ref().unwrap_or(&empty))?),
    })
}

fn gcm(message: &Outgoing, key: &[u8], data: &[u8]) -> Done<Vec<u8>> {
    let cipher = match key.len() {
        16 => Cipher::aes_128_gcm(),
        24 => Cipher::aes_192_gcm(),
        32 => Cipher::aes_256_gcm(),
        _ => return Err(Failure::Failed("An AES key is 16, 24 or 32 bytes".into())),
    };
    let (iv, aad) = (bytes(message.iv.as_deref()), bytes(message.additional_data.as_deref()));
    if message.op == "crypto.encrypt" {
        let mut tag = [0; 16];
        let mut sealed = openssl::symm::encrypt_aead(cipher, key, Some(&iv), &aad, data, &mut tag)?;
        sealed.extend_from_slice(&tag);
        return Ok(sealed);
    }
    let Some(split) = data.len().checked_sub(16) else {
        return Err(Failure::Failed("The data is shorter than its tag".into()));
    };
    Ok(openssl::symm::decrypt_aead(cipher, key, Some(&iv), &aad, &data[..split], &data[split..])?)
}

fn generate(message: &Outgoing) -> Done<Jwk> {
    let name = message.name.as_deref().unwrap_or("");
    Ok(match name {
        "ECDSA" | "ECDH" => {
            let curve = message.named_curve.as_deref().unwrap_or("");
            let group = group(curve)?;
            let key = EcKey::generate(&group)?;
            let (x, y) = coordinates(&group, key.public_key())?;
            let size = field_size(&group);
            Jwk { kty: Some("EC".into()), crv: Some(curve.into()), x: Some(x), y: Some(y), d: Some(based_url(&key.private_key().to_vec_padded(size)?)), ..Jwk::default() }
        }
        "Ed25519" | "X25519" => {
            let key = if name == "Ed25519" { PKey::generate_ed25519()? } else { PKey::generate_x25519()? };
            let (public, private) = (key.raw_public_key()?, key.raw_private_key()?);
            Jwk { kty: Some("OKP".into()), crv: Some(name.into()), x: Some(based_url(&public)), d: Some(based_url(&private)), ..Jwk::default() }
        }
        "RSASSA-PKCS1-v1_5" | "RSA-PSS" => {
            let exponent = match message.public_exponent.as_deref() {
                Some(text) => BigNum::from_slice(&bytes(Some(text)))?,
                None => BigNum::from_u32(65537)?,
            };
            let key = Rsa::generate_with_e(message.modulus_length.unwrap_or(0), &exponent)?;
            let int = |value: Option<&BigNumRef>| value.map(|value| based_url(&value.to_vec()));
            Jwk {
                kty: Some("RSA".into()),
                n: int(Some(key.n())),
                e: int(Some(key.e())),
                d: int(Some(key.d())),
                p: int(key.p()),
                q: int(key.q()),
                dp: int(key.dmp1()),
                dq: int(key.dmq1()),
                qi: int(key.iqmp()),
                ..Jwk::default()
            }
        }
        _ => return Err(unsupported(name)),
    })
}

fn sign(name: &str, key: &Jwk, hash: impl Fn() -> Done<MessageDigest>, salt: Option<i32>, data: &[u8]) -> Done<Vec<u8>> {
    Ok(match name {
        "ECDSA" => {
            let (group, private) = ec_private(key)?;
            let signature = EcdsaSig::sign(&openssl::hash::hash(hash()?, data)?, &private)?;
            let size = field_size(&group);
            [signature.r().to_vec_padded(size)?, signature.s().to_vec_padded(size)?].concat()
        }
        "Ed25519" => {
            let key = PKey::private_key_from_raw_bytes(&url(&key.d), Id::ED25519)?;
            Signer::new_without_digest(&key)?.sign_oneshot_to_vec(data)?
        }
        "RSASSA-PKCS1-v1_5" | "RSA-PSS" => {
            let key = PKey::from_rsa(rsa_private(key)?)?;
            let mut signer = Signer::new(hash()?, &key)?;
            if name == "RSA-PSS" {
                signer.set_rsa_padding(Padding::PKCS1_PSS)?;
                signer.set_rsa_pss_saltlen(RsaPssSaltlen::custom(salt.unwrap_or(0)))?;
                signer.set_rsa_mgf1_md(hash()?)?;
            }
            signer.sign_oneshot_to_vec(data)?
        }
        _ => return Err(unsupported(name)),
    })
}

/// A signature that doesn't parse is false; a key that doesn't, or an algorithm the host lacks, still fails.
fn verify(name: &str, key: &Jwk, hash: impl Fn() -> Done<MessageDigest>, salt: Option<i32>, data: &[u8], signature: &[u8]) -> Done<bool> {
    let checked = |result: Result<bool, ErrorStack>| Ok(result.unwrap_or(false));
    match name {
        "ECDSA" => {
            let (group, public) = ec_public(key)?;
            let digest = openssl::hash::hash(hash()?, data)?;
            let size = field_size(&group);
            if signature.len() != 2 * size as usize {
                return Ok(false);
            }
            checked((|| {
                let (r, s) = signature.split_at(size as usize);
                EcdsaSig::from_private_components(BigNum::from_slice(r)?, BigNum::from_slice(s)?)?.verify(&digest, &public)
            })())
        }
        "Ed25519" => {
            let key = okp_public(key, Id::ED25519)?;
            checked(Verifier::new_without_digest(&key).and_then(|mut verifier| verifier.verify_oneshot(signature, data)))
        }
        "RSASSA-PKCS1-v1_5" | "RSA-PSS" => {
            let key = PKey::from_rsa(Rsa::from_public_components(BigNum::from_slice(&url(&key.n))?, BigNum::from_slice(&url(&key.e))?)?)?;
            let digest = hash()?;
            checked((|| {
                let mut verifier = Verifier::new(digest, &key)?;
                if name == "RSA-PSS" {
                    verifier.set_rsa_padding(Padding::PKCS1_PSS)?;
                    verifier.set_rsa_pss_saltlen(RsaPssSaltlen::custom(salt.unwrap_or(0)))?;
                    verifier.set_rsa_mgf1_md(digest)?;
                }
                verifier.verify_oneshot(signature, data)
            })())
        }
        _ => Err(unsupported(name)),
    }
}

fn derive(name: &str, key: &Jwk, other: &Jwk) -> Done<Vec<u8>> {
    let (own, theirs) = match name {
        "ECDH" => (PKey::from_ec_key(ec_private(key)?.1)?, PKey::from_ec_key(ec_public(other)?.1)?),
        "X25519" => (PKey::private_key_from_raw_bytes(&url(&key.d), Id::X25519)?, okp_public(other, Id::X25519)?),
        _ => return Err(unsupported(name)),
    };
    let mut deriver = Deriver::new(&own)?;
    deriver.set_peer(&theirs)?;
    Ok(deriver.derive_to_vec()?)
}

fn digest(name: Option<&str>) -> Done<MessageDigest> {
    match name.unwrap_or("") {
        "SHA-1" => Ok(MessageDigest::sha1()),
        "SHA-256" => Ok(MessageDigest::sha256()),
        "SHA-384" => Ok(MessageDigest::sha384()),
        "SHA-512" => Ok(MessageDigest::sha512()),
        other => Err(unsupported(other)),
    }
}

fn group(curve: &str) -> Done<EcGroup> {
    let nid = match curve {
        "P-256" => Nid::X9_62_PRIME256V1,
        "P-384" => Nid::SECP384R1,
        "P-521" => Nid::SECP521R1,
        _ => return Err(unsupported(curve)),
    };
    Ok(EcGroup::from_curve_name(nid)?)
}

fn field_size(group: &EcGroup) -> i32 {
    group.degree().div_ceil(8) as i32
}

fn coordinates(group: &EcGroup, point: &openssl::ec::EcPointRef) -> Done<(String, String)> {
    let (mut x, mut y, mut context) = (BigNum::new()?, BigNum::new()?, BigNumContext::new()?);
    point.affine_coordinates(group, &mut x, &mut y, &mut context)?;
    let size = field_size(group);
    Ok((based_url(&x.to_vec_padded(size)?), based_url(&y.to_vec_padded(size)?)))
}

/// A private EC key; one without x and y gets its public point from d.
fn ec_private(key: &Jwk) -> Done<(EcGroup, EcKey<Private>)> {
    let group = group(key.crv.as_deref().unwrap_or(""))?;
    let d = BigNum::from_slice(&url(&key.d))?;
    let mut point = EcPoint::new(&group)?;
    let mut context = BigNumContext::new()?;
    point.mul_generator2(&group, &d, &mut context)?;
    let private = EcKey::from_private_components(&group, &d, &point)?;
    Ok((group, private))
}

fn ec_public(key: &Jwk) -> Done<(EcGroup, EcKey<Public>)> {
    let group = group(key.crv.as_deref().unwrap_or(""))?;
    if key.x.is_none() {
        let (group, private) = ec_private(key)?;
        let public = EcKey::from_public_key(&group, private.public_key())?;
        return Ok((group, public));
    }
    let (x, y) = (BigNum::from_slice(&url(&key.x))?, BigNum::from_slice(&url(&key.y))?);
    let public = EcKey::from_public_key_affine_coordinates(&group, &x, &y)?;
    Ok((group, public))
}

/// An Ed25519 or X25519 public key, from x or else from the private d.
fn okp_public(key: &Jwk, id: Id) -> Done<PKey<Public>> {
    let raw = match &key.x {
        Some(_) => url(&key.x),
        None => PKey::private_key_from_raw_bytes(&url(&key.d), id)?.raw_public_key()?,
    };
    Ok(PKey::public_key_from_raw_bytes(&raw, id)?)
}

fn rsa_private(key: &Jwk) -> Done<Rsa<Private>> {
    let number = |value: &Option<String>| BigNum::from_slice(&url(value));
    let mut builder = RsaPrivateKeyBuilder::new(number(&key.n)?, number(&key.e)?, number(&key.d)?)?;
    if key.p.is_some() && key.q.is_some() {
        builder = builder.set_factors(number(&key.p)?, number(&key.q)?)?;
    }
    if key.dp.is_some() && key.dq.is_some() && key.qi.is_some() {
        builder = builder.set_crt_params(number(&key.dp)?, number(&key.dq)?, number(&key.qi)?)?;
    }
    Ok(builder.build())
}

fn unsupported(name: &str) -> Failure {
    Failure::Unsupported(format!("This host has no {name}"))
}

fn bytes(text: Option<&str>) -> Vec<u8> {
    glib::base64_decode(text.unwrap_or(""))
}

fn url(text: &Option<String>) -> Vec<u8> {
    let standard: String = text.as_deref().unwrap_or("").chars().map(|c| match c {
        '-' => '+',
        '_' => '/',
        c => c,
    }).collect();
    let padding = "=".repeat((4 - standard.len() % 4) % 4);
    glib::base64_decode(&(standard + &padding))
}

fn based(bytes: &[u8]) -> String {
    encode(glib::base64_encode(bytes).as_str())
}

fn based_url(bytes: &[u8]) -> String {
    glib::base64_encode(bytes).trim_end_matches('=').replace('+', "-").replace('/', "_")
}
