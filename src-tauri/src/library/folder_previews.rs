use crate::app::storage;
use crate::decode::formats::{is_raw_file, is_supported_image_file};
use crate::library::file_ops::{is_cloud_placeholder, read_file_mapped};
use crate::library::thumbnails::{resolve_thumbnail_cache_dir, try_load_embedded_raw_preview};
use crate::metadata::exif_processing;
use exif::{In, Tag};
use image::metadata::Orientation;
use image::{DynamicImage, ImageFormat};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use tauri::AppHandle;

const PREVIEW_PICKS: usize = 8;
const DEFAULT_ASPECT: f32 = 1.5;
const TINY_EDGE: u32 = 240;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PreviewPick {
    pub path: String,
    pub rating: u8,
    /// Width over height as displayed, known before any pixels load.
    pub aspect: f32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderPreview {
    pub path: String,
    pub picks: Vec<PreviewPick>,
    pub starred: usize,
}

#[derive(Deserialize)]
struct SidecarRating {
    #[serde(default)]
    rating: Option<u8>,
}

/// `k` items evenly spaced across `items`, so a folder holding several scenes shows each of them.
fn spread<T: Clone>(items: &[T], k: usize) -> Vec<T> {
    if items.len() <= k {
        return items.to_vec();
    }
    (0..k)
        .map(|i| items[(2 * i + 1) * items.len() / (2 * k)].clone())
        .collect()
}

/// Rated shots first (highest rating, then name), then an even spread over the rest.
fn choose(shots: &[PreviewPick], k: usize) -> Vec<PreviewPick> {
    let mut starred: Vec<&PreviewPick> = shots.iter().filter(|s| s.rating > 0).collect();
    starred.sort_by(|a, b| b.rating.cmp(&a.rating).then_with(|| a.path.cmp(&b.path)));
    starred.truncate(k);
    let rest: Vec<PreviewPick> = shots.iter().filter(|s| s.rating == 0).cloned().collect();
    let mut picks: Vec<PreviewPick> = starred.into_iter().cloned().collect();
    picks.extend(spread(&rest, k - picks.len()));
    picks
}

fn read_rating(path: &Path) -> u8 {
    if is_cloud_placeholder(path) {
        return 0;
    }
    std::fs::read_to_string(path)
        .ok()
        .and_then(|content| serde_json::from_str::<SidecarRating>(&content).ok())
        .and_then(|sidecar| sidecar.rating)
        .unwrap_or(0)
}

/// One shot per file stem, so a RAW + JPEG pair counts once and shows its JPEG.
fn folder_preview(dir: &Path) -> FolderPreview {
    let mut images: Vec<String> = Vec::new();
    let mut sidecars: Vec<String> = Vec::new();
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.ends_with(".rrdata") {
            sidecars.push(name);
        } else if is_supported_image_file(&name) {
            images.push(name);
        }
    }
    images.sort();

    let mut shots: BTreeMap<String, (PreviewPick, bool)> = BTreeMap::new();
    let mut stem_of: HashMap<&str, String> = HashMap::new();
    for name in &images {
        let stem = Path::new(name)
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| name.clone());
        let path = dir.join(name).to_string_lossy().into_owned();
        let is_raw = is_raw_file(name);
        let shot = shots.entry(stem.clone()).or_insert_with(|| {
            (
                PreviewPick {
                    path: path.clone(),
                    rating: 0,
                    aspect: DEFAULT_ASPECT,
                },
                is_raw,
            )
        });
        if shot.1 && !is_raw {
            *shot = (
                PreviewPick {
                    path,
                    rating: shot.0.rating,
                    aspect: DEFAULT_ASPECT,
                },
                false,
            );
        }
        stem_of.insert(name.as_str(), stem);
    }
    for sidecar in &sidecars {
        let image = sidecar.trim_end_matches(".rrdata");
        if let Some(stem) = stem_of.get(image)
            && let Some(shot) = shots.get_mut(stem)
        {
            shot.0.rating = shot.0.rating.max(read_rating(&dir.join(sidecar)));
        }
    }

    let all: Vec<PreviewPick> = shots.into_values().map(|(pick, _)| pick).collect();
    let mut picks = choose(&all, PREVIEW_PICKS);
    for pick in &mut picks {
        pick.aspect = orientation_and_aspect(Path::new(&pick.path)).1;
    }
    FolderPreview {
        path: dir.to_string_lossy().into_owned(),
        starred: all.iter().filter(|s| s.rating > 0).count(),
        picks,
    }
}

fn exif_uint(exif: &exif::Exif, tag: Tag, ifd: In) -> Option<u32> {
    exif.get_field(tag, ifd)?.value.get_uint(0)
}

/// EXIF orientation and displayed aspect, read from headers only.
fn orientation_and_aspect(path: &Path) -> (u32, f32) {
    let exif = exif_processing::read_exif_from_path(path);
    let orientation = exif
        .as_ref()
        .and_then(|e| exif_uint(e, Tag::Orientation, In::PRIMARY))
        .unwrap_or(1);
    let size = if is_raw_file(path) {
        exif.as_ref().and_then(|e| {
            Some((
                exif_uint(e, Tag::PixelXDimension, In::PRIMARY)?,
                exif_uint(e, Tag::PixelYDimension, In::PRIMARY)?,
            ))
        })
    } else {
        image::image_dimensions(path).ok()
    };
    let aspect = match size {
        Some((w, h)) if w > 0 && h > 0 && (5..=8).contains(&orientation) => h as f32 / w as f32,
        Some((w, h)) if w > 0 && h > 0 => w as f32 / h as f32,
        _ => DEFAULT_ASPECT,
    };
    (orientation, aspect)
}

/// The small JPEG cameras store in EXIF IFD1 (about 160×120).
fn exif_thumbnail(path: &Path) -> Option<DynamicImage> {
    let mmap = read_file_mapped(path).ok()?;
    let exif = exif_processing::read_exif(&mmap)?;
    let offset = exif_uint(&exif, Tag::JPEGInterchangeFormat, In::THUMBNAIL)? as usize;
    let len = exif_uint(&exif, Tag::JPEGInterchangeFormatLength, In::THUMBNAIL)? as usize;
    let tiff = if exif_processing::is_tiff(&mmap) {
        &mmap[..]
    } else {
        exif.buf()
    };
    image::load_from_memory_with_format(tiff.get(offset..offset + len)?, ImageFormat::Jpeg).ok()
}

/// Centre crop to `aspect`, which removes the black bars of a letterboxed 4:3 EXIF thumbnail.
fn crop_to_aspect(img: DynamicImage, aspect: f32) -> DynamicImage {
    let (w, h) = (img.width(), img.height());
    let current = w as f32 / h.max(1) as f32;
    if (current / aspect - 1.0).abs() < 0.02 {
        return img;
    }
    if current > aspect {
        let width = ((h as f32 * aspect).round() as u32).clamp(1, w);
        img.crop_imm((w - width) / 2, 0, width, h)
    } else {
        let height = ((w as f32 / aspect).round() as u32).clamp(1, h);
        img.crop_imm(0, (h - height) / 2, w, height)
    }
}

/// EXIF thumbnail first, then a RAW's embedded preview, then a full decode.
fn tiny_preview(path: &Path) -> Option<DynamicImage> {
    let (orientation, aspect) = orientation_and_aspect(path);
    let orient = |mut img: DynamicImage| {
        img.apply_orientation(
            Orientation::from_exif(orientation as u8).unwrap_or(Orientation::NoTransforms),
        );
        img
    };
    let img = match exif_thumbnail(path) {
        Some(thumbnail) => orient(thumbnail),
        None if is_raw_file(path) => try_load_embedded_raw_preview(path, 0)?,
        None => orient(image::open(path).ok()?),
    };
    Some(crop_to_aspect(img, aspect).thumbnail(TINY_EDGE, TINY_EDGE))
}

// ponytail: keyed by path, size and mtime, so it always shows the unedited original.
// Lives in the grid's thumbnail folder, which counts it toward the cache limit and evicts it with the rest.
fn cache_path(app_handle: &AppHandle, path: &Path) -> Option<PathBuf> {
    let meta = std::fs::metadata(path).ok()?;
    let mtime = meta
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_nanos();
    let key = blake3::hash(format!("{}|{}|{mtime}", path.display(), meta.len()).as_bytes());
    let dir = resolve_thumbnail_cache_dir(app_handle).ok()?;
    Some(dir.join(format!("{}_tiny.jpg", key.to_hex())))
}

#[tauri::command]
pub async fn get_folder_previews(paths: Vec<String>) -> Result<Vec<FolderPreview>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        paths
            .par_iter()
            .map(|path| folder_preview(Path::new(path)))
            .collect()
    })
    .await
    .map_err(|e| e.to_string())
}

/// Path of a tiny cached JPEG of `path`, made on first request.
#[tauri::command]
pub async fn get_folder_preview_thumbnail(
    path: String,
    app_handle: AppHandle,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let source = Path::new(&path);
        let cached = cache_path(&app_handle, source)
            .ok_or_else(|| format!("No preview cache path for {path}"))?;
        if cached.exists() {
            storage::mark_used(&cached);
        } else {
            let img = tiny_preview(source).ok_or_else(|| format!("No preview for {path}"))?;
            if let Some(dir) = cached.parent() {
                std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
            }
            let partial = cached.with_extension("part");
            img.to_rgb8()
                .save_with_format(&partial, ImageFormat::Jpeg)
                .map_err(|e| e.to_string())?;
            std::fs::rename(&partial, &cached).map_err(|e| e.to_string())?;
            storage::record_thumbnail_write(std::fs::metadata(&cached).map_or(0, |m| m.len()));
        }
        Ok(cached.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pick(path: &str, rating: u8) -> PreviewPick {
        PreviewPick {
            path: path.to_string(),
            rating,
            aspect: DEFAULT_ASPECT,
        }
    }

    #[test]
    fn letterboxed_thumbnail_crops_to_photo_aspect() {
        let thumb = DynamicImage::new_rgb8(160, 120);
        let wide = crop_to_aspect(thumb.clone(), 16.0 / 9.0);
        assert_eq!((wide.width(), wide.height()), (160, 90));
        let tall = crop_to_aspect(thumb.clone(), 9.0 / 16.0);
        assert_eq!((tall.width(), tall.height()), (68, 120));
        assert_eq!(crop_to_aspect(thumb, 4.0 / 3.0).height(), 120);
    }

    fn file_name(pick: &PreviewPick) -> &str {
        Path::new(&pick.path).file_name().unwrap().to_str().unwrap()
    }

    #[test]
    fn starred_first_then_even_spread() {
        let ratings = [0, 0, 5, 0, 0, 0, 0, 4, 0, 0];
        let shots: Vec<PreviewPick> = "abcdefghij"
            .chars()
            .zip(ratings)
            .map(|(c, rating)| pick(&c.to_string(), rating))
            .collect();
        let names: Vec<String> = choose(&shots, 4).into_iter().map(|p| p.path).collect();
        assert_eq!(names, ["c", "h", "d", "i"]);
    }

    #[test]
    fn small_folders_show_everything() {
        let shots = vec![pick("a", 0), pick("b", 0)];
        assert_eq!(choose(&shots, 8), shots);
    }

    #[test]
    fn raw_jpeg_pair_counts_once_and_keeps_rating() {
        let dir = std::env::temp_dir().join(format!("rr-folder-preview-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for name in ["A.JPG", "A.RAF", "B.RW2"] {
            std::fs::write(dir.join(name), b"").unwrap();
        }
        std::fs::write(dir.join("A.RAF.rrdata"), br#"{"rating":3}"#).unwrap();
        let preview = folder_preview(&dir);
        std::fs::remove_dir_all(&dir).unwrap();

        let names: Vec<&str> = preview.picks.iter().map(file_name).collect();
        assert_eq!(names, ["A.JPG", "B.RW2"]);
        assert_eq!(preview.picks[0].rating, 3);
        assert_eq!(preview.starred, 1);
    }
}
