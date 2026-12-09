//! Small and medium thumbnail JPEGs of an untouched JPEG straight from macOS ImageIO: a reduced-size decode, resized and encoded natively.

use objc2_core_foundation::{
    CFBoolean, CFData, CFDictionary, CFMutableData, CFNumber, CFRetained, CFString, CFType, CFURL,
};
use objc2_core_graphics::CGImage;
use objc2_image_io::{
    CGImageDestination, CGImageSource, kCGImageDestinationLossyCompressionQuality,
    kCGImageSourceCreateThumbnailFromImageAlways, kCGImageSourceCreateThumbnailWithTransform,
    kCGImageSourceShouldCacheImmediately, kCGImageSourceThumbnailMaxPixelSize,
};
use std::path::Path;

fn thumbnail(source: &CGImageSource, max_px: u32) -> Option<CFRetained<CGImage>> {
    let max = CFNumber::new_i32(max_px as i32);
    let yes = CFBoolean::new(true);
    let keys: [&CFString; 4] = unsafe {
        [
            kCGImageSourceThumbnailMaxPixelSize,
            kCGImageSourceCreateThumbnailWithTransform,
            kCGImageSourceShouldCacheImmediately,
            kCGImageSourceCreateThumbnailFromImageAlways,
        ]
    };
    let values: [&CFType; 4] = [&max, yes, yes, yes];
    let options = CFDictionary::from_slices(&keys, &values);
    unsafe { source.thumbnail_at_index(0, Some(options.as_ref())) }
}

fn encode_jpeg(image: &CGImage) -> Option<Vec<u8>> {
    let data = CFMutableData::new(None, 0)?;
    let jpeg = CFString::from_static_str("public.jpeg");
    let destination = unsafe { CGImageDestination::with_data(&data, &jpeg, 1, None) }?;
    let quality = CFNumber::new_f64(0.75);
    let properties = CFDictionary::<CFString, CFType>::from_slices(
        &[unsafe { kCGImageDestinationLossyCompressionQuality }],
        &[&quality],
    );
    unsafe {
        destination.add_image(image, Some(properties.as_ref()));
        destination.finalize()
    }
    .then(|| data.to_vec())
}

/// Small and medium JPEG bytes, or None when ImageIO cannot read the file.
pub fn generate(source_path: &Path, small: u32, medium: u32) -> Option<(Vec<u8>, Vec<u8>)> {
    let url = CFURL::from_file_path(source_path)?;
    let source = unsafe { CGImageSource::with_url(&url, None) }?;
    let medium_jpeg = encode_jpeg(&*thumbnail(&source, medium)?)?;
    let medium_source =
        unsafe { CGImageSource::with_data(&CFData::from_bytes(&medium_jpeg), None) }?;
    let small_jpeg = encode_jpeg(&*thumbnail(&medium_source, small)?)?;
    Some((small_jpeg, medium_jpeg))
}
