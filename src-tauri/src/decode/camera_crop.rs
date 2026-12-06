use rawler::decoders::Orientation;
use rawler::formats::tiff::GenericTiffReader;
use rawler::formats::tiff::reader::TiffReader;
use rawler::imgop::{Dim2, Point, Rect};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// The crop the camera applied to its own JPEG, in pixels of the developed and oriented frame.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct CameraCrop {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
    pub frame_width: u32,
    pub frame_height: u32,
}

impl CameraCrop {
    pub fn adjustments(&self) -> [(&'static str, Value); 2] {
        [
            (
                "crop",
                json!({
                    "unit": "px",
                    "x": self.x,
                    "y": self.y,
                    "width": self.width,
                    "height": self.height,
                }),
            ),
            ("aspectRatio", json!(self.width as f64 / self.height as f64)),
        ]
    }

    /// The same crop on an image that shows the whole frame at another size, `None` for an
    /// image of another shape, such as a preview the camera already cropped.
    pub fn scaled_to(&self, width: u32, height: u32) -> Option<(u32, u32, u32, u32)> {
        let (sx, sy) = (
            width as f64 / self.frame_width as f64,
            height as f64 / self.frame_height as f64,
        );
        if (sx / sy - 1.0).abs() > 0.01 {
            return None;
        }
        let scale = |value: u32, factor: f64| (value as f64 * factor).round() as u32;
        let (x, y) = (scale(self.x, sx), scale(self.y, sy));
        let crop_width = scale(self.width, sx).min(width.saturating_sub(x));
        let crop_height = scale(self.height, sy).min(height.saturating_sub(y));
        (crop_width > 0 && crop_height > 0).then_some((x, y, crop_width, crop_height))
    }
}

const PANASONIC_MAGIC: [u8; 4] = [0x49, 0x49, 0x55, 0x00];
const PANASONIC_CROP_TOP: u16 = 0x002f;
const PANASONIC_CROP_LEFT: u16 = 0x0030;
const PANASONIC_CROP_BOTTOM: u16 = 0x0031;
const PANASONIC_CROP_RIGHT: u16 = 0x0032;

/// The rectangle of the sensor the camera kept for its JPEG, as the file records it.
pub fn sensor_crop(file_bytes: &[u8]) -> Option<Rect> {
    if !file_bytes.starts_with(&PANASONIC_MAGIC) {
        return None;
    }
    let tiff = GenericTiffReader::new_with_buffer(file_bytes, 0, 0, Some(1)).ok()?;
    let border = |tag: u16| tiff.get_entry(tag).map(|entry| entry.force_usize(0));
    let (top, left) = (border(PANASONIC_CROP_TOP)?, border(PANASONIC_CROP_LEFT)?);
    let (bottom, right) = (
        border(PANASONIC_CROP_BOTTOM)?,
        border(PANASONIC_CROP_RIGHT)?,
    );
    (right > left && bottom > top)
        .then(|| Rect::new(Point::new(left, top), Dim2::new(right - left, bottom - top)))
}

/// Places a sensor rectangle in the developed `frame` of the sensor, turned to `orientation`.
/// `None` when the rectangle keeps the whole frame.
pub fn place(sensor_crop: Rect, frame: Rect, orientation: Orientation) -> Option<CameraCrop> {
    let crop = sensor_crop.intersect(&frame)?;
    if crop.d == frame.d || crop.d.w == 0 || crop.d.h == 0 {
        return None;
    }
    let (x, y, w, h) = (
        crop.p.x - frame.p.x,
        crop.p.y - frame.p.y,
        crop.d.w,
        crop.d.h,
    );
    let (frame_w, frame_h) = (frame.d.w, frame.d.h);
    let (right, bottom) = (frame_w - x - w, frame_h - y - h);
    let (x, y, w, h, frame_w, frame_h) = match orientation {
        Orientation::Normal => (x, y, w, h, frame_w, frame_h),
        Orientation::HorizontalFlip => (right, y, w, h, frame_w, frame_h),
        Orientation::Rotate180 => (right, bottom, w, h, frame_w, frame_h),
        Orientation::VerticalFlip => (x, bottom, w, h, frame_w, frame_h),
        Orientation::Transpose => (y, x, h, w, frame_h, frame_w),
        Orientation::Rotate90 => (bottom, x, h, w, frame_h, frame_w),
        Orientation::Transverse => (bottom, right, h, w, frame_h, frame_w),
        Orientation::Rotate270 => (y, right, h, w, frame_h, frame_w),
    };
    Some(CameraCrop {
        x: x as u32,
        y: y as u32,
        width: w as u32,
        height: h as u32,
        frame_width: frame_w as u32,
        frame_height: frame_h as u32,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::render::geometry::apply_orientation;
    use image::{DynamicImage, GenericImageView, RgbImage};

    const ORIENTATIONS: [Orientation; 8] = [
        Orientation::Normal,
        Orientation::HorizontalFlip,
        Orientation::Rotate180,
        Orientation::VerticalFlip,
        Orientation::Transpose,
        Orientation::Rotate90,
        Orientation::Transverse,
        Orientation::Rotate270,
    ];

    #[test]
    fn placed_crop_keeps_the_same_pixels_in_every_orientation() {
        let frame = Rect::new(Point::new(8, 8), Dim2::new(12, 9));
        let sensor_crop = Rect::new(Point::new(10, 9), Dim2::new(7, 4));
        let developed = DynamicImage::ImageRgb8(RgbImage::from_fn(12, 9, |x, y| {
            image::Rgb([x as u8, y as u8, 0])
        }));
        let kept = developed.crop_imm(2, 1, 7, 4);

        for orientation in ORIENTATIONS {
            let crop = place(sensor_crop, frame, orientation).unwrap();
            let oriented = apply_orientation(developed.clone(), orientation);
            assert_eq!(
                (crop.frame_width, crop.frame_height),
                oriented.dimensions(),
                "{orientation:?}"
            );
            assert_eq!(
                oriented
                    .crop_imm(crop.x, crop.y, crop.width, crop.height)
                    .to_rgb8(),
                apply_orientation(kept.clone(), orientation).to_rgb8(),
                "{orientation:?}"
            );
        }
    }

    #[test]
    fn a_crop_of_the_whole_frame_is_no_crop() {
        let frame = Rect::new(Point::new(8, 8), Dim2::new(5184, 3888));
        let whole_sensor = Rect::new(Point::new(0, 0), Dim2::new(5264, 3904));
        assert_eq!(place(frame, frame, Orientation::Normal), None);
        assert_eq!(place(whole_sensor, frame, Orientation::Rotate90), None);
    }

    #[test]
    fn panasonic_crop_borders_land_in_the_developed_frame() {
        let frame = Rect::new(Point::new(8, 8), Dim2::new(5184, 3888));
        let sensor_crop = Rect::new(Point::new(8, 492), Dim2::new(5184, 2920));
        let landscape = place(sensor_crop, frame, Orientation::Normal).unwrap();
        assert_eq!(
            (landscape.x, landscape.y, landscape.width, landscape.height),
            (0, 484, 5184, 2920)
        );
        let portrait = place(sensor_crop, frame, Orientation::Rotate90).unwrap();
        assert_eq!(
            (portrait.x, portrait.y, portrait.width, portrait.height),
            (484, 0, 2920, 5184)
        );
        assert_eq!(portrait.scaled_to(1440, 1920), Some((179, 0, 1081, 1920)));
        assert_eq!(portrait.scaled_to(1080, 1920), None);
    }

    #[test]
    fn files_without_panasonic_crop_tags_have_no_sensor_crop() {
        assert_eq!(sensor_crop(b"II*\0\x08\0\0\0\0\0"), None);
        assert_eq!(sensor_crop(b"FUJIFILMCCD-RAW "), None);
    }
}
