import { motion } from "framer-motion";
import PropTypes from "prop-types";
import {
    FaArrowRight,
    FaExternalLinkAlt,
    FaGithub,
    FaStar,
} from "react-icons/fa";

import Button from "./Button";

import {
    isHttpUrl,
    isSafeProjectImageUrl,
    isSafeProjectPagePath,
    projectImageDimensions,
    projectPagePath,
} from "../../lib/projectPages";

function ProjectCard({ project }) {
    const technologies = project.techStack || project.technologies || [];
    const hasLiveDemo = isHttpUrl(project.live);
    const hasGithub = isHttpUrl(project.github);
    const imageAlt = project.imageAlt || project.title;
    const generatedPageHref = projectPagePath(project.slug || "");
    const pageHref = isSafeProjectPagePath(generatedPageHref)
        ? generatedPageHref
        : null;
    const safeImage = isSafeProjectImageUrl(project.image)
        ? project.image
        : null;
    const hasImageLink = Boolean(safeImage && pageHref);
    const dimensions = hasImageLink
        ? projectImageDimensions(project)
        : { width: undefined, height: undefined };
    const { width, height } = dimensions;

    return (
        <motion.article
            className={`project-card ${
                project.featured ? "featured-project" : ""
            }`}
            whileHover={{ y: -8 }}
            transition={{ duration: 0.3 }}
        >
            {project.featured && (
                <div className="featured-badge">
                    <FaStar />
                    <span>Featured</span>
                </div>
            )}

            {hasImageLink && (
                <a
                    className="project-image-link"
                    href={pageHref}
                    aria-label={`View case study image: ${project.title}`}
                >
                    <img
                        src={safeImage}
                        alt={imageAlt}
                        width={width}
                        height={height}
                        loading="lazy"
                        decoding="async"
                    />
                    <span className="project-image-hint" aria-hidden="true">
                        View case study <FaArrowRight />
                    </span>
                </a>
            )}

            <div className="project-content">
                <h3 className="project-title">{project.title}</h3>

                <p className="project-description">{project.description}</p>

                {technologies.length > 0 && (
                    <div className="project-tech">
                        {technologies.map((tech) => (
                            <span key={tech}>{tech}</span>
                        ))}
                    </div>
                )}

                <div className="project-buttons">
                    <Button
                        href={pageHref}
                        variant="primary"
                        ariaLabel={`View case study: ${project.title}`}
                    >
                        View case study
                        <FaArrowRight aria-hidden="true" />
                    </Button>

                    {hasGithub && (
                        <Button
                            href={project.github}
                            target="_blank"
                            rel="noopener noreferrer"
                            variant="outline"
                            className="project-icon-link"
                            ariaLabel={`View ${project.title} source code on GitHub`}
                        >
                            <FaGithub aria-hidden="true" />
                        </Button>
                    )}

                    {hasLiveDemo && (
                        <Button
                            href={project.live}
                            target="_blank"
                            rel="noopener noreferrer"
                            variant="outline"
                            className="project-icon-link"
                            ariaLabel={`View ${project.title} live demo`}
                        >
                            <FaExternalLinkAlt aria-hidden="true" />
                        </Button>
                    )}
                </div>
            </div>
        </motion.article>
    );
}

ProjectCard.propTypes = {
    project: PropTypes.shape({
        title: PropTypes.string.isRequired,
        description: PropTypes.string.isRequired,
        slug: PropTypes.string,
        image: PropTypes.string,
        imageAlt: PropTypes.string,
        github: PropTypes.string,
        live: PropTypes.string,
        featured: PropTypes.bool,
        category: PropTypes.string,
        techStack: PropTypes.arrayOf(PropTypes.string),
        technologies: PropTypes.arrayOf(PropTypes.string),
    }).isRequired,
};

export default ProjectCard;
