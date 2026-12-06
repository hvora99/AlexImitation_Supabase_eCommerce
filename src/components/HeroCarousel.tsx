'use client';

import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';

const SLIDES = [
  {
    id: 1,
    image: '/images/banners/hero-01.png',
    heading: 'Divine Designs. Timeless Collection.',
    description: 'Explore devotional keychains and spiritual accessories at wholesale prices.',
    primaryAction: { label: 'Shop Keychains', href: '/categories/sample-keychain' },
  },
  {
    id: 2,
    image: '/images/banners/hero-02.png',
    heading: 'Designer Keychains for Every Style.',
    description: 'Discover unique designs and attractive metal finishes.',
    primaryAction: { label: 'Explore Collection', href: '/products' },
  },
  {
    id: 3,
    image: '/images/banners/hero-03.png',
    heading: 'Everyday School Essentials.',
    description: 'Explore Etinity compass boxes, lunch boxes and stationery accessories.',
    primaryAction: { label: 'Shop Etinity', href: '/categories/jjj' },
  }
];

export default function HeroCarousel() {
  const [currentSlide, setCurrentSlide] = useState(0);
  const [isPaused, setIsPaused] = useState(false);

  const nextSlide = useCallback(() => {
    setCurrentSlide((prev) => (prev + 1) % SLIDES.length);
  }, []);

  const prevSlide = useCallback(() => {
    setCurrentSlide((prev) => (prev - 1 + SLIDES.length) % SLIDES.length);
  }, []);

  useEffect(() => {
    if (isPaused) return;
    const interval = setInterval(nextSlide, 5000);
    return () => clearInterval(interval);
  }, [nextSlide, isPaused]);

  return (
    <section
      className="hero-carousel"
      onMouseEnter={() => setIsPaused(true)}
      onMouseLeave={() => setIsPaused(false)}
      onFocus={() => setIsPaused(true)}
      onBlur={() => setIsPaused(false)}
      aria-roledescription="carousel"
      aria-label="Featured Products"
    >
      <div className="carousel-inner" style={{ transform: `translateX(-${currentSlide * 100}%)` }}>
        {SLIDES.map((slide, index) => (
          <div
            key={slide.id}
            className="carousel-slide"
            aria-roledescription="slide"
            aria-label={`${index + 1} of ${SLIDES.length}`}
            aria-hidden={currentSlide !== index}
          >
            <div className="carousel-image-wrapper">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={slide.image} alt="" className="carousel-image" style={{ objectFit: 'cover', objectPosition: 'right' }} />
            </div>
            <div className="container slide-container">
              <div className="slide-content">
                <h1 className="slide-title">{slide.heading}</h1>
                <p className="slide-description">{slide.description}</p>
                <div className="slide-actions">
                  <Link href={slide.primaryAction.href} className="btn btn-primary" tabIndex={currentSlide === index ? 0 : -1}>
                    {slide.primaryAction.label}
                  </Link>
                </div>
              </div>
            </div>
          </div>
        ))}
      </div>

      <button className="carousel-control prev" onClick={prevSlide} aria-label="Previous slide">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="15 18 9 12 15 6"></polyline></svg>
      </button>
      <button className="carousel-control next" onClick={nextSlide} aria-label="Next slide">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 18 15 12 9 6"></polyline></svg>
      </button>

      <div className="carousel-indicators">
        {SLIDES.map((_, index) => (
          <button
            key={index}
            className={`indicator ${currentSlide === index ? 'active' : ''}`}
            onClick={() => setCurrentSlide(index)}
            aria-label={`Go to slide ${index + 1}`}
            aria-current={currentSlide === index}
          />
        ))}
      </div>
    </section>
  );
}
