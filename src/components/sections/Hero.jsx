import { motion, useReducedMotion } from "framer-motion";
import { TypeAnimation } from "react-type-animation";
import {
    FaArrowRight,
    FaDownload,
    FaMapMarkerAlt,
} from "react-icons/fa";

import { certifications, projects } from "../../generated/content";
import { profile } from "../../lib/publicContent";
import { resolvePublicResumeUrl } from "../../lib/resumeUrl.js";
import Button from "../common/Button";
import SocialLinks from "../common/SocialLinks";

function validHeroStats(stats) {
    if (!Array.isArray(stats)) return [];

    return stats
        .filter(
            (stat) =>
                stat &&
                typeof stat === "object" &&
                typeof stat.label === "string" &&
                stat.label.trim() &&
                typeof stat.value === "string" &&
                stat.value.trim()
        )
        .map((stat) => ({
            label: stat.label.trim(),
            value: stat.value.trim(),
        }));
}

function Hero() {
    const reduceMotion = useReducedMotion();
    const roles = Array.isArray(profile.roles) ? profile.roles : [];
    const resumeUrl = resolvePublicResumeUrl(profile.resume);
    const cmsStats = validHeroStats(profile.stats);
    const fallbackStats = [
        {
            label: "Projects",
            value: String(
                Array.isArray(projects)
                    ? projects.filter((project) => project.indexable !== false).length
                    : 0
            ),
        },
        {
            label: "Certifications",
            value: String(
                Array.isArray(certifications) ? certifications.length : 0
            ),
        },
    ];
    const heroStats = cmsStats.length > 0 ? cmsStats : fallbackStats;
    const portraitAlt =
        typeof profile.name === "string" && profile.name.trim()
            ? `Portrait of ${profile.name.trim()}`
            : "Portfolio owner portrait";

    const containerVariants = {
        hidden: { opacity: 0 },
        visible: {
            opacity: 1,
            transition: {
                staggerChildren: 0.2,
                delayChildren: 0.5,
            }
        }
    };

    const itemVariants = {
        hidden: { opacity: 0, y: 20 },
        visible: { opacity: 1, y: 0, transition: { duration: 0.5 } }
    };

    return (
        <section
            id="home"
            className="hero-section"
            aria-label="Home"
        >
            <div className="container">
                <div className="hero-content">

                    {/* ================= LEFT ================= */}
                    <motion.div
                        className="hero-left"
                        initial={{ opacity: 0, x: -40 }}
                        whileInView={{ opacity: 1, x: 0 }}
                        viewport={{ once: true }}
                        transition={{ duration: 0.8 }}
                    >
                        <span className="hero-greeting">
                            {profile.greeting}
                        </span>

                        {profile.availableForInternship && (
                            <div className="hero-status">
                                <span>
                                    <span className="pulse-dot"></span>
                                    {profile.internshipText}
                                </span>
                            </div>
                        )}

                        <h1 className="hero-title">
                            {profile.name}
                        </h1>

                        <h2 className="hero-subtitle">
                            {reduceMotion ? (
                                roles[0] || profile.title
                            ) : (
                                <TypeAnimation
                                    sequence={roles.flatMap((role) => [
                                        role,
                                        2000,
                                    ])}
                                    speed={60}
                                    repeat={Infinity}
                                    cursor
                                />
                            )}
                        </h2>

                        <div className="hero-location">
                            <FaMapMarkerAlt aria-hidden="true" />
                            <span>
                                {profile.location}
                            </span>
                        </div>

                        <p className="hero-description">
                            {profile.description}
                        </p>

                        {/* ================= STATS ================= */}
                        <motion.div 
                            className="hero-stats"
                            variants={containerVariants}
                            initial="hidden"
                            whileInView="visible"
                            viewport={{ once: true }}
                        >
                            {heroStats.map((stat, index) => (
                                <motion.div
                                    key={`${stat.label}-${index}`}
                                    className="hero-stat"
                                    variants={itemVariants}
                                >
                                    <h3>{stat.value}</h3>
                                    <span>{stat.label}</span>
                                </motion.div>
                            ))}
                        </motion.div>

                        {/* ================= BUTTONS ================= */}
                        <div className="hero-buttons">
                            <Button
                                href="#projects"
                                variant="primary"
                            >
                                Explore My Work
                                <FaArrowRight />
                            </Button>

                            {resumeUrl ? (
                                <Button
                                    href={resumeUrl}
                                    download
                                    variant="outline"
                                >
                                    Download Resume
                                    <FaDownload />
                                </Button>
                            ) : (
                                <p className="hero-description hero-resume-note">
                                    Resume is currently unavailable.
                                </p>
                            )}
                        </div>

                        {/* ================= SOCIAL ================= */}
                        <SocialLinks
                            className="hero-social"
                            showLabel
                        />
                    </motion.div>

                    {/* ================= RIGHT ================= */}
                    <motion.div
                        className="hero-right"
                        initial={{ opacity: 0, x: 40 }}
                        whileInView={{ opacity: 1, x: 0 }}
                        viewport={{ once: true }}
                        transition={{ duration: 0.8, delay: 0.2 }}
                    >
                        <div className="hero-visual">
                            {/* Circular profile image with professional gradient ring */}
                            <div className="hero-image-frame">
                                <img
                                    src={profile.profileImage}
                                    alt={portraitAlt}
                                    className="hero-image"
                                    loading="eager"
                                    fetchPriority="high"
                                />
                            </div>
                        </div>
                    </motion.div>

                </div>
            </div>
        </section>
    );
}

export default Hero;