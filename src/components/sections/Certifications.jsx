import { motion } from "framer-motion";

import {
    FaExternalLinkAlt,
} from "react-icons/fa";


import { certificates } from "../../lib/publicContent";
import { normalizeExternalUrl } from "../../lib/urlContract.js";

import SectionTitle from "../common/SectionTitle";

import "../../styles/certifications.css";


function Certifications() {


    return (

        <section
            id="certifications"
            className="certifications-section"
            aria-label="Certifications"
        >

            <div className="container">


                <SectionTitle

                    tag="Certifications"

                    title="Continuous Learning"

                    description=
                    "Professional certifications representing my learning journey in Full Stack Development, Data Science, and Artificial Intelligence."

                />



                <div className="certification-grid">


                    {
                        certificates.map(
                            (certificate,index)=>{

                            const credentialHref =
                                normalizeExternalUrl(certificate.credential);

                            return (

                            <motion.article

                                key={certificate.title}

                                className={`certificate-card${
                                    certificate.description
                                        ? ""
                                        : " certificate-card-no-description"
                                }`}


                                initial={{
                                    opacity:0,
                                    y:30
                                }}


                                whileInView={{
                                    opacity:1,
                                    y:0
                                }}


                                viewport={{
                                    once:true
                                }}


                                transition={{
                                    delay:index*0.15
                                }}

                            >


                                <div className="certificate-icon">

                                    {certificate.icon}

                                </div>



                                <h3>

                                    {certificate.title}

                                </h3>



                                <span className="certificate-issuer">

                                    {certificate.issuer}

                                </span>



                                {certificate.description && (
                                    <p>
                                        {certificate.description}
                                    </p>
                                )}



                                {credentialHref && (
                                    <a

                                        href={credentialHref}

                                        target="_blank"

                                        rel="noopener noreferrer"

                                    >

                                        View Credential

                                        <FaExternalLinkAlt />

                                    </a>
                                )}


                            </motion.article>

                            );
                            }
                        )
                    }


                </div>


            </div>


        </section>

    );

}


export default Certifications;